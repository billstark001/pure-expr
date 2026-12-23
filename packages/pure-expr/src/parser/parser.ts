import type { JSToken, JSTokenKind } from '../lexer/index.js'
import type {
  BindingPattern as PublicBindingPattern,
  ExpressionNode as PublicExpressionNode,
} from '../node-types.js'
import {
  BINARY_OPERATOR_INFO,
  getInfixOperatorInfo,
  isAssignmentOperator,
  isBinaryKeywordOperator,
  isBinaryOperator,
  isLogicalOperator,
  isUnaryKeywordOperator,
  isUnarySymbolOperator,
  isUpdateOperator,
  PREC,
} from '../operators.js'
import {
  isArrowFunctionStart as detectArrowFunctionStart,
  parseArrowFunction as parseArrowFunctionWithBindings,
  parseBindingPattern as parseBindingPatternWithDelegate,
  type ParserBindingDelegate,
} from './bindings.js'
import { checkLimit, ParseBudget, validateSyntaxBudget } from './budget.js'
import {
  type CollectionParserDelegate,
  parseArrayLiteral,
  parseObjectLiteral,
} from './collections.js'
import { JSIncompleteParseError, JSParseError, type JSParserOptions } from './errors.js'
import { finalizeAst } from './finalize.js'
import { RESERVED_IDENTIFIERS } from './grammar.js'
import type {
  ArrowFunctionExpression,
  BinaryExpression,
  CallExpression,
  ChainExpression,
  ConditionalExpression,
  ExpressionNode,
  AssignmentPattern as InternalAssignmentPattern,
  BindingPattern as InternalBindingPattern,
  LogicalExpression,
  MemberExpression,
  PipelineExpression,
  SequenceExpression,
  SpreadElement,
  TaggedTemplateExpression,
  TemplateLiteral,
  TopicReference,
  UnaryExpression,
  UpdateExpression,
} from './node-types.js'
import { isIdentifierName, parseStringValue } from './shared.js'
import { buildTemplateAstNode } from './template.js'
import {
  assertValidLogicalMixing,
  validateBindingTopicUsage,
  validateExpressionTopicUsage,
  validateTopicUsage,
} from './validation.js'

export interface JSExpressionPrefixResult {
  expression: PublicExpressionNode
  end: number
  nextToken?: JSToken
  rolledBack: boolean
}

export interface JSBindingPrefixResult {
  pattern: PublicBindingPattern
  end: number
  nextToken?: JSToken
  rolledBack: boolean
}

// #region Public parser

/** Pratt-style parser that converts tokens into expression AST nodes. */
export class JSExpressionParser {
  protected pos = 0
  private budget: ParseBudget
  private rolledBack = false
  private parenthesizedNodes = new WeakSet<ExpressionNode>()
  private readonly src: string

  constructor(
    private readonly tokens: JSToken[],
    private readonly opts: JSParserOptions = {},
    src = '',
  ) {
    this.src = src
    this.budget = new ParseBudget(opts)
  }

  // #region Entry points

  parse(): PublicExpressionNode {
    return finalizeAst(this.parseInternal(true, false), this.src, this.opts.locations)
  }

  parsePrefix(incomplete: 'error' | 'rollback' = 'error'): JSExpressionPrefixResult {
    this.beginPrefix(incomplete)
    const node = this.parseInternal(false, incomplete === 'rollback')
    return {
      expression: finalizeAst(node, this.src, this.opts.locations),
      end: this.lastEnd(),
      nextToken: this.tokens[this.pos],
      rolledBack: this.rolledBack,
    }
  }

  parseBindingPattern(): PublicBindingPattern {
    const node = this.parseBindingInternal(true, false)
    return finalizeAst(node, this.src, this.opts.locations)
  }

  parseBindingPrefix(incomplete: 'error' | 'rollback' = 'error'): JSBindingPrefixResult {
    this.beginPrefix(incomplete)
    const node = this.parseBindingInternal(false, incomplete === 'rollback')
    return {
      pattern: finalizeAst(node, this.src, this.opts.locations),
      end: this.lastEnd(),
      nextToken: this.tokens[this.pos],
      rolledBack: this.rolledBack,
    }
  }

  private beginPrefix(incomplete: 'error' | 'rollback'): void {
    this.rolledBack = false
    // A speculative continuation may be discarded. Charge only the retained AST.
    if (incomplete === 'rollback') this.budget = new ParseBudget({})
  }

  private parseInternal(requireComplete: boolean, rollbackOnIncomplete: boolean): ExpressionNode {
    if (this.tokens.length === 0) throw new JSParseError('Empty expression')
    const node = this.parseSequenceExpr(rollbackOnIncomplete)
    if (requireComplete && this.pos < this.tokens.length) {
      const t = this.peek()!
      throw new JSParseError(`Unexpected token '${t.value}' after expression`, t, this.src)
    }
    // Template interpolations inherit the enclosing topic and are checked
    // as part of the completed tree, including all surrounding parentheses.
    if (!this.budget.isNested) {
      this.validateBudget(node, 'expression')
      validateTopicUsage(node, this.parenthesizedNodes, this.src)
    }
    return node
  }

  private parseBindingInternal(
    requireComplete: boolean,
    rollbackOnIncomplete: boolean,
  ): InternalBindingPattern {
    if (this.tokens.length === 0) throw new JSParseError('Empty binding pattern')
    let node = parseBindingPatternWithDelegate(this.createBindingDelegate())
    if (this.peek()?.kind === 'op' && this.peek()!.value === '=') {
      const continuationStart = this.pos
      this.advance()
      try {
        node = {
          type: 'AssignmentPattern',
          left: node,
          right: this.parseNestedAssignment(),
          start: node.start,
          end: this.lastEnd(),
        } satisfies InternalAssignmentPattern
      } catch (error) {
        if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
          this.rollbackTo(continuationStart)
        } else {
          throw error
        }
      }
    }
    if (requireComplete && this.pos < this.tokens.length) {
      const token = this.peek()!
      throw new JSParseError(
        `Unexpected token '${token.value}' after binding pattern`,
        token,
        this.src,
      )
    }
    this.validateBudget(node, 'binding')
    validateBindingTopicUsage(node, this.parenthesizedNodes, this.src)
    return node
  }

  private validateBudget(
    node: ExpressionNode | InternalBindingPattern,
    kind: 'expression' | 'binding',
  ): void {
    // Token offsets may refer to a larger host document or start mid-source.
    checkLimit('source length', this.lastEnd() - this.tokens[0].start, this.opts.maxSourceLength)
    validateSyntaxBudget(node, this.opts, kind)
  }

  // #endregion

  // #region Expression parsing

  private parseSequenceExpr(rollbackOnIncomplete = false): ExpressionNode {
    const first = this.parseAssignmentExpr(rollbackOnIncomplete)
    let expressions: ExpressionNode[] | undefined

    while (this.peek()?.kind === 'op' && this.peek()!.value === ',') {
      const continuationStart = this.pos
      this.advance()
      let right: ExpressionNode
      try {
        right = this.parseNestedAssignment(rollbackOnIncomplete)
      } catch (error) {
        if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
          this.rollbackTo(continuationStart)
          break
        }
        throw error
      }
      // Flatten a leading grouped sequence once, keeping its own array intact.
      expressions ??= first.type === 'SequenceExpression' ? first.expressions.slice() : [first]
      expressions.push(right)
    }

    if (!expressions) return first
    return {
      type: 'SequenceExpression',
      expressions,
      start: first.start,
      end: this.lastEnd(),
    } satisfies SequenceExpression
  }

  // A right operand can finish the enclosing prefix. Delimited subexpressions
  // and the consequent of a ternary must still parse to completion.
  private parseNestedAssignment(rollbackOnIncomplete = false): ExpressionNode {
    return this.budget.nested(() => this.parseAssignmentExpr(rollbackOnIncomplete))
  }

  private parseAssignmentExpr(rollbackOnIncomplete = false): ExpressionNode {
    if (this.isArrowFunctionStart()) {
      if (!rollbackOnIncomplete) return this.parseArrowFunction()
      const continuationStart = this.pos
      try {
        return this.parseArrowFunction(true)
      } catch (error) {
        if (!(error instanceof JSIncompleteParseError)) throw error
        // A parameter list can be a valid expression on its own, e.g. (x).
        // If not, leave the incomplete arrow for its enclosing parser.
        this.pos = continuationStart
        let prefix: ExpressionNode
        try {
          prefix = this.parsePipeExpr()
        } catch (fallbackError) {
          if (fallbackError instanceof JSParseError) throw error
          throw fallbackError
        }
        this.rolledBack = true
        return prefix
      }
    }
    if (!this.opts.allowAssignments) return this.parsePipeExpr(rollbackOnIncomplete)
    const left = this.parsePipeExpr(rollbackOnIncomplete)
    const assignment = this.peek()
    if (assignment?.kind !== 'op' || !isAssignmentOperator(assignment.value)) {
      return left
    }
    this.assertWritableTarget(left, assignment, 'assigned')
    const continuationStart = this.pos
    this.advance()
    try {
      return {
        type: 'AssignmentExpression',
        operator: assignment.value,
        left,
        right: this.parseNestedAssignment(rollbackOnIncomplete),
        start: left.start,
        end: this.lastEnd(),
      }
    } catch (error) {
      if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
        this.rollbackTo(continuationStart)
        return left
      }
      throw error
    }
  }

  private parsePipeExpr(rollbackOnIncomplete = false): ExpressionNode {
    let left = this.parseConditionalExpr(rollbackOnIncomplete)

    while (this.peek()?.kind === 'op' && this.peek()!.value === '|>') {
      const continuationStart = this.pos
      const pipe = this.advance()!
      let right: ExpressionNode
      try {
        right = this.parseNestedAssignment(rollbackOnIncomplete)
      } catch (error) {
        if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
          this.rollbackTo(continuationStart)
          break
        }
        throw error
      }
      // An unfinished call may have contained the only topic in the pipe.
      if (this.rolledBack) {
        validateSyntaxBudget(right, this.budget.options, 'expression')
        if (validateExpressionTopicUsage(right, true, this.parenthesizedNodes, this.src) === 0) {
          this.rollbackTo(continuationStart)
          break
        }
      }
      left = {
        type: 'PipelineExpression',
        left,
        right,
        start: left.start ?? pipe.start,
        end: this.lastEnd(),
      } satisfies PipelineExpression
    }

    return left
  }

  private parseConditionalExpr(rollbackOnIncomplete = false): ExpressionNode {
    const test = this.parseShortCircuitExpr(rollbackOnIncomplete)
    if (this.peek()?.kind !== 'op' || this.peek()!.value !== '?') return test

    const continuationStart = this.pos
    this.advance()
    try {
      const consequent = this.parseNestedAssignment()
      this.expectOp(':', 'Expected `:` in ternary expression')
      const alternate = this.parseNestedAssignment(rollbackOnIncomplete)

      return {
        type: 'ConditionalExpression',
        test,
        consequent,
        alternate,
        start: test.start,
        end: this.lastEnd(),
      } satisfies ConditionalExpression
    } catch (error) {
      if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
        this.rollbackTo(continuationStart)
        return test
      }
      throw error
    }
  }

  private parseShortCircuitExpr(rollbackOnIncomplete = false): ExpressionNode {
    return this.parseExpr(PREC.NULLCOAL, rollbackOnIncomplete)
  }

  private parseNestedExpr(minPrec: number, rollbackOnIncomplete = false): ExpressionNode {
    return this.budget.nested(() => this.parseExpr(minPrec, rollbackOnIncomplete))
  }

  // parseExpr(minPrec) — standard Pratt loop
  private parseExpr(minPrec: number, rollbackOnIncomplete = false): ExpressionNode {
    let left = this.parsePrimary(rollbackOnIncomplete)

    for (;;) {
      const t = this.peek()
      if (!t) break
      const continuationStart = this.pos

      try {
        // ── Postfix: member access, call, optional chaining ──────────
        if (
          left.type === 'UpdateExpression' &&
          !this.parenthesizedNodes.has(left) &&
          (t.kind === 'template' || (t.kind === 'op' && ['.', '?.', '[', '('].includes(t.value)))
        ) {
          throw new JSParseError('Parenthesize the update expression before chaining', t, this.src)
        }
        if (t.kind === 'op' && t.value === '.' && PREC.POSTFIX >= minPrec) {
          this.advance()
          const prop = this.expectPropertyName('.')
          left = this.appendMember(
            left,
            { type: 'Identifier', name: prop.value, start: prop.start, end: prop.end },
            false,
            false,
            prop.end,
          )
          continue
        }

        if (t.kind === 'op' && t.value === '?.' && PREC.POSTFIX >= minPrec) {
          this.advance()
          const next = this.peek()
          if (next?.kind === 'op' && next.value === '(') {
            this.advance()
            const args = this.parseArgList()
            left = this.appendCall(left, args, true, this.lastEnd())
          } else if (next?.kind === 'op' && next.value === '[') {
            this.advance()
            const prop = this.budget.nested(() => this.parseSequenceExpr())
            this.expectOp(']')
            left = this.appendMember(left, prop, true, true, this.lastEnd())
          } else {
            const prop = this.expectPropertyName('?.')
            left = this.appendMember(
              left,
              { type: 'Identifier', name: prop.value, start: prop.start, end: prop.end },
              false,
              true,
              prop.end,
            )
          }
          continue
        }

        if (t.kind === 'op' && t.value === '[' && PREC.POSTFIX >= minPrec) {
          this.advance()
          const prop = this.budget.nested(() => this.parseSequenceExpr())
          this.expectOp(']')
          left = this.appendMember(left, prop, true, false, this.lastEnd())
          continue
        }

        if (t.kind === 'op' && t.value === '(' && PREC.POSTFIX >= minPrec) {
          this.advance()
          const args = this.parseArgList()
          left = this.appendCall(left, args, false, this.lastEnd())
          continue
        }

        // Update expressions bind after member/call access but before infix operators.
        if (t.kind === 'op' && isUpdateOperator(t.value) && PREC.POSTFIX >= minPrec) {
          if (!this.opts.allowAssignments) {
            throw new JSParseError(
              `Update operator '${t.value}' is not allowed in read-only expressions`,
              t,
              this.src,
            )
          }
          if (this.hasLineTerminatorBetween(left.end, t.start)) break
          this.assertWritableTarget(left, t, 'updated')
          this.advance()
          left = {
            type: 'UpdateExpression',
            operator: t.value,
            argument: left,
            prefix: false,
            start: left.start,
            end: t.end,
          } satisfies UpdateExpression
          continue
        }

        // Tagged template literal
        if (t.kind === 'template' && PREC.POSTFIX >= minPrec) {
          if (this.opts.allowTaggedTemplates === false) {
            throw new JSParseError(
              'Tagged template literals are not enabled in this context (pass { allowTaggedTemplates: true })',
              t,
              this.src,
            )
          }
          if (left.type === 'ChainExpression' && !this.parenthesizedNodes.has(left)) {
            throw new JSParseError(
              'Tagged templates are not allowed in an optional chain',
              t,
              this.src,
            )
          }
          this.advance()
          const quasi = this.buildTemplateNode(t, true)
          left = {
            type: 'TaggedTemplateExpression',
            tag: left,
            quasi,
            start: left.start,
            end: quasi.end,
          } satisfies TaggedTemplateExpression
          continue
        }

        // ── Keyword infix operators ────────────────────────────────────
        if (t.kind === 'identifier' && isBinaryKeywordOperator(t.value)) {
          if (t.value === 'in' && this.opts.allowIn === false) break
          const prec = BINARY_OPERATOR_INFO[t.value].precedence
          if (prec < minPrec) break
          this.advance()
          const right = this.parseNestedExpr(prec + 1, rollbackOnIncomplete)
          left = {
            type: 'BinaryExpression',
            operator: t.value,
            left,
            right,
            start: left.start,
            end: this.lastEnd(),
          } satisfies BinaryExpression
          continue
        }

        // ── Regular infix operators ───────────────────────────────────
        if (t.kind === 'op') {
          if (isAssignmentOperator(t.value)) {
            if (!this.opts.allowAssignments) {
              throw new JSParseError(
                `Assignment operator '${t.value}' is not allowed in read-only expressions`,
                t,
                this.src,
              )
            }
            break
          }

          const info = getInfixOperatorInfo(t.value)
          if (!info || info.precedence < minPrec) break

          if (
            t.value === '**' &&
            (left.type === 'UnaryExpression' || left.type === 'AwaitExpression') &&
            !this.parenthesizedNodes.has(left)
          ) {
            throw new JSParseError(
              'Parenthesize the unary expression on the left of ** or the exponentiation itself',
              t,
              this.src,
            )
          }

          this.advance()
          const nextMin = info.associativity === 'right' ? info.precedence : info.precedence + 1
          const right = this.parseNestedExpr(nextMin, rollbackOnIncomplete)

          // Logical operators get their own node type
          if (isLogicalOperator(t.value)) {
            assertValidLogicalMixing(t.value, left, right, t, this.parenthesizedNodes, this.src)
            left = {
              type: 'LogicalExpression',
              operator: t.value,
              left,
              right,
              start: left.start,
              end: this.lastEnd(),
            } satisfies LogicalExpression
          } else if (isBinaryOperator(t.value)) {
            left = {
              type: 'BinaryExpression',
              operator: t.value,
              left,
              right,
              start: left.start,
              end: this.lastEnd(),
            } satisfies BinaryExpression
          } else {
            break
          }
          continue
        }

        break
      } catch (error) {
        if (rollbackOnIncomplete && error instanceof JSIncompleteParseError) {
          this.rollbackTo(continuationStart)
          break
        }
        throw error
      }
    }

    return left
  }

  private unwrapOpenChain(left: ExpressionNode): {
    expression: ExpressionNode
    chained: boolean
  } {
    if (left.type === 'ChainExpression' && !this.parenthesizedNodes.has(left)) {
      return { expression: left.expression, chained: true }
    }
    return { expression: left, chained: false }
  }

  private appendMember(
    left: ExpressionNode,
    property: ExpressionNode,
    computed: boolean,
    optional: boolean,
    end: number,
  ): ExpressionNode {
    const { expression: object, chained } = this.unwrapOpenChain(left)
    const member = {
      type: 'MemberExpression',
      object,
      property,
      computed,
      optional,
      start: left.start,
      end,
    } satisfies MemberExpression

    return optional || chained
      ? ({
          type: 'ChainExpression',
          expression: member,
          start: left.start,
          end,
        } satisfies ChainExpression)
      : member
  }

  private appendCall(
    left: ExpressionNode,
    args: Array<ExpressionNode | SpreadElement>,
    optional: boolean,
    end: number,
  ): ExpressionNode {
    const { expression: callee, chained } = this.unwrapOpenChain(left)
    const call = {
      type: 'CallExpression',
      callee,
      arguments: args,
      optional,
      start: left.start,
      end,
    } satisfies CallExpression

    return optional || chained
      ? ({
          type: 'ChainExpression',
          expression: call,
          start: left.start,
          end,
        } satisfies ChainExpression)
      : call
  }

  // #endregion

  // #region Primary parsing

  // parsePrimary — null-denotation (prefix position)
  private parsePrimary(rollbackOnIncomplete: boolean): ExpressionNode {
    const t = this.peek()
    if (!t) throw new JSIncompleteParseError('Unexpected end of expression')

    // ── Literals ────────────────────────────────────────────────────
    if (t.kind === 'number') {
      this.advance()
      const raw = t.value.replace(/_/g, '') // numeric separators
      return { type: 'Literal', value: Number(raw), raw: t.value, start: t.start, end: t.end }
    }
    if (t.kind === 'bigint') {
      this.advance()
      const raw = t.value.replace(/_/g, '').slice(0, -1) // remove 'n'
      return {
        type: 'Literal',
        value: BigInt(
          raw.startsWith('0x') || raw.startsWith('0o') || raw.startsWith('0b') ? raw : raw,
        ),
        bigint: BigInt(raw).toString(),
        raw: t.value,
        start: t.start,
        end: t.end,
      }
    }
    if (t.kind === 'string') {
      this.advance()
      return {
        type: 'Literal',
        value: parseStringValue(t, this.src),
        raw: t.value,
        start: t.start,
        end: t.end,
      }
    }
    if (t.kind === 'boolean') {
      this.advance()
      return {
        type: 'Literal',
        value: t.value === 'true',
        raw: t.value,
        start: t.start,
        end: t.end,
      }
    }
    if (t.kind === 'null') {
      this.advance()
      return { type: 'Literal', value: null, raw: t.value, start: t.start, end: t.end }
    }
    if (t.kind === 'undefined') {
      this.advance()
      return { type: 'Identifier', name: 'undefined', start: t.start, end: t.end }
    }
    if (t.kind === 'regex') {
      if (this.opts.allowRegexLiterals === false) {
        throw new JSParseError(
          'Regular expression literals are not enabled in this context (pass { allowRegexLiterals: true })',
          t,
          this.src,
        )
      }
      this.advance()
      const lastSlash = t.value.lastIndexOf('/')
      return {
        type: 'Literal',
        value: null,
        regex: {
          pattern: t.value.slice(1, lastSlash),
          flags: t.value.slice(lastSlash + 1),
        },
        raw: t.value,
        start: t.start,
        end: t.end,
      }
    }
    if (t.kind === 'template') {
      if (this.opts.allowTemplateLiterals === false) {
        throw new JSParseError(
          'Template literals are not enabled in this context (pass { allowTemplateLiterals: true })',
          t,
          this.src,
        )
      }
      this.advance()
      return this.buildTemplateNode(t, false)
    }

    // ── Identifier ──────────────────────────────────────────────────
    if (t.kind === 'identifier') {
      // Unary keyword operators
      if (isUnaryKeywordOperator(t.value)) {
        this.advance()
        const argument = this.parseNestedExpr(PREC.UNARY, rollbackOnIncomplete)
        return {
          type: 'UnaryExpression',
          operator: t.value,
          prefix: true,
          argument,
          start: t.start,
          end: this.lastEnd(),
        } satisfies UnaryExpression
      }
      if (t.value === 'await') {
        if (!this.opts.allowAwait)
          throw new JSParseError(
            "'await' is not enabled in this context (pass { allowAwait: true })",
            t,
            this.src,
          )
        this.advance()
        const argument = this.parseNestedExpr(PREC.UNARY, rollbackOnIncomplete)
        return { type: 'AwaitExpression', argument, start: t.start, end: this.lastEnd() }
      }

      if (RESERVED_IDENTIFIERS.has(t.value)) {
        throw new JSParseError(`'${t.value}' is not allowed as an identifier`, t, this.src)
      }
      this.advance()
      return { type: 'Identifier', name: t.value, start: t.start, end: t.end }
    }

    // ── Unary prefix operators ───────────────────────────────────────
    if (t.kind === 'op') {
      if (t.value === '%') {
        this.advance()
        return { type: 'TopicReference', start: t.start, end: t.end } satisfies TopicReference
      }

      if (isUnarySymbolOperator(t.value)) {
        this.advance()
        const argument = this.parseNestedExpr(PREC.UNARY, rollbackOnIncomplete)
        return {
          type: 'UnaryExpression',
          operator: t.value,
          prefix: true,
          argument,
          start: t.start,
          end: this.lastEnd(),
        } satisfies UnaryExpression
      }

      if (isUpdateOperator(t.value)) {
        if (!this.opts.allowAssignments) {
          throw new JSParseError(
            `Update operator '${t.value}' is not allowed in read-only expressions`,
            t,
            this.src,
          )
        }
        this.advance()
        const argument = this.parseNestedExpr(PREC.UNARY, rollbackOnIncomplete)
        this.assertWritableTarget(argument, t, 'updated')
        return {
          type: 'UpdateExpression',
          operator: t.value,
          argument,
          prefix: true,
          start: t.start,
          end: this.lastEnd(),
        } satisfies UpdateExpression
      }

      // Grouping expression
      if (t.value === '(') {
        this.advance()
        if (this.peek()?.value === ')') {
          // empty parens only valid as arrow function params, not allowed
          throw new JSParseError('Empty parentheses are not a valid expression', t, this.src)
        }
        const expr = this.budget.nested(() => this.parseSequenceExpr(), false)
        this.expectOp(')')
        this.parenthesizedNodes.add(expr)
        return expr
      }

      // Array literal
      if (t.value === '[') {
        return parseArrayLiteral(this.createCollectionDelegate(), t)
      }

      // Object literal
      if (t.value === '{') {
        return parseObjectLiteral(this.createCollectionDelegate(), t)
      }
    }

    throw new JSParseError(`Unexpected token '${t.value}'`, t, this.src)
  }

  private parseArgList(): Array<ExpressionNode | SpreadElement> {
    const args: Array<ExpressionNode | SpreadElement> = []
    while (this.peek()?.value !== ')') {
      if (!this.peek()) throw new JSIncompleteParseError('Unterminated argument list')
      checkLimit('call argument count', args.length + 1, this.budget.options.maxCallArguments)
      if (this.peek()!.value === '...') {
        const s = this.advance()!
        args.push({
          type: 'SpreadElement',
          argument: this.parseNestedAssignment(),
          start: s.start,
          end: this.lastEnd(),
        })
      } else {
        args.push(this.parseNestedAssignment())
      }
      if (this.peek()?.value === ',') this.advance()
      else break
    }
    this.expectOp(')', 'Unterminated argument list, expected )')
    return args
  }

  // #endregion

  // #region Arrow parsing

  private createCollectionDelegate(): CollectionParserDelegate {
    return {
      src: this.src,
      budget: this.budget,
      peek: (offset = 0) => this.peek(offset),
      advance: () => this.advance(),
      lastEnd: () => this.lastEnd(),
      expectOp: (raw, message) => this.expectOp(raw, message),
      parseAssignmentExpr: () => this.parseNestedAssignment(),
    }
  }

  private createBindingDelegate(): ParserBindingDelegate {
    return {
      opts: this.opts,
      src: this.src,
      budget: this.budget,
      peek: (offset = 0) => this.peek(offset),
      advance: () => this.advance(),
      lastEnd: () => this.lastEnd(),
      expect: (kind, msg) => this.expect(kind, msg),
      expectOp: (raw, msg) => this.expectOp(raw, msg),
      parseAssignmentExpr: (rollback) => this.parseNestedAssignment(rollback),
      hasLineTerminatorBetween: (start, end) => this.hasLineTerminatorBetween(start, end),
    }
  }

  private isArrowFunctionStart(): boolean {
    return detectArrowFunctionStart(this.createBindingDelegate())
  }

  private parseArrowFunction(rollbackOnIncomplete = false): ArrowFunctionExpression {
    return parseArrowFunctionWithBindings(this.createBindingDelegate(), rollbackOnIncomplete)
  }

  // #endregion

  // #region Parser helpers

  private buildTemplateNode(tok: JSToken, tagged: boolean): TemplateLiteral {
    checkLimit(
      'template expression count',
      tok.tmpl!.exprTokens.length,
      this.budget.options.maxTemplateExpressions,
    )
    return buildTemplateAstNode(tok, tagged, this.src, (exprTokens) => {
      const parser = new JSExpressionParser(exprTokens, this.opts, this.src)
      parser.budget = this.budget
      parser.parenthesizedNodes = this.parenthesizedNodes
      return this.budget.nested(() => parser.parseInternal(true, false))
    })
  }

  private hasLineTerminatorBetween(start: number | undefined, end: number | undefined): boolean {
    if (start === undefined || end === undefined || !this.src) return false
    return /[\n\r\u2028\u2029]/.test(this.src.slice(start, end))
  }

  private assertWritableTarget(
    node: ExpressionNode,
    token: JSToken,
    action: 'assigned' | 'updated',
  ): asserts node is Extract<ExpressionNode, { type: 'Identifier' | 'MemberExpression' }> {
    if (node.type === 'Identifier') return
    if (node.type === 'MemberExpression') {
      if (!this.opts.allowMemberWrites) {
        throw new JSParseError(
          'Member writes are not enabled in this context (pass { allowMemberWrites: true })',
          token,
          this.src,
        )
      }
      return
    }
    throw new JSParseError(
      `Only identifiers and member properties can be ${action}`,
      token,
      this.src,
    )
  }

  private peek(offset = 0): JSToken | undefined {
    // Once an operand rolls back, outer precedence levels must leave the
    // same continuation untouched for the caller.
    if (this.rolledBack) return undefined
    return this.tokens[this.pos + offset]
  }
  private advance(): JSToken | undefined {
    const token = this.tokens[this.pos++]
    if (token) this.budget.accept(token)
    return token
  }
  private lastEnd(): number {
    return this.tokens[this.pos - 1]?.end ?? 0
  }

  private rollbackTo(position: number): void {
    this.pos = position
    this.rolledBack = true
  }

  private expectPropertyName(operator: '.' | '?.'): JSToken {
    const token = this.advance()
    const message = `Expected property name after ${operator}`
    if (!token) throw new JSIncompleteParseError(message, undefined, this.src)
    if (!isIdentifierName(token)) throw new JSParseError(message, token, this.src)
    return token
  }

  private expect(kind: JSTokenKind, msg?: string): JSToken {
    const t = this.advance()
    if (!t) {
      throw new JSIncompleteParseError(
        msg ?? `Expected ${kind}, got 'end of input'`,
        undefined,
        this.src,
      )
    }
    if (t.kind !== kind)
      throw new JSParseError(msg ?? `Expected ${kind}, got '${t.value}'`, t, this.src)
    return t
  }

  private expectOp(raw: string, msg?: string): JSToken {
    const t = this.advance()
    if (!t) {
      throw new JSIncompleteParseError(
        msg ?? `Expected '${raw}', got 'end of input'`,
        this.tokens[this.pos - 1],
        this.src,
      )
    }
    if (t.value !== raw)
      throw new JSParseError(msg ?? `Expected '${raw}', got '${t.value}'`, t, this.src)
    return t
  }

  // #endregion
}

// #endregion
