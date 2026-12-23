import { type JSToken, MAX_PARSE_NESTING } from '../lexer/types.js'
import type {
  AssignmentProperty,
  BindingPattern,
  ExpressionNode,
  Property,
  TemplateElement,
} from '../node-types.js'
import { JSParseError, type JSParserOptions } from './errors.js'

export function checkLimit(label: string, size: number, max: number | undefined): void {
  if (max !== undefined && size > max) {
    throw new JSParseError(`Expression exceeds maximum ${label} (${max})`)
  }
}

export function validateSourceLength(
  expression: string,
  options: Pick<JSParserOptions, 'maxSourceLength'>,
): void {
  checkLimit('source length', expression.length, options.maxSourceLength)
}

// Long left-associative trees are built iteratively but walked recursively.
const MAX_TREE_DEPTH = 1024

/** Bound work while parsing. The completed tree is checked separately for exact totals. */
export class ParseBudget {
  private nesting = 0
  private depth = 1
  private nodes = 0

  constructor(readonly options: JSParserOptions) {}

  get isNested(): boolean {
    return this.nesting !== 0
  }

  nested<T>(parse: () => T, addsDepth = true): T {
    const depth = this.depth + (addsDepth ? 1 : 0)
    checkLimit('AST depth', depth, this.options.maxAstDepth)
    checkLimit('syntax nesting', this.nesting + 1, MAX_PARSE_NESTING)
    this.nesting++
    const previous = this.depth
    this.depth = depth
    try {
      return parse()
    } finally {
      this.depth = previous
      this.nesting--
    }
  }

  // Count only tokens guaranteed to contribute a node. Punctuation such
  // as grouping parentheses and commas can disappear from the final tree.
  accept(token: JSToken): void {
    if (this.options.maxAstNodes === undefined) return
    if (token.kind === 'op' && token.value !== '[' && token.value !== '{' && token.value !== '...')
      return
    checkLimit('AST node count', ++this.nodes, this.options.maxAstNodes)
  }
}

type SyntaxNode = ExpressionNode | BindingPattern | Property | AssignmentProperty | TemplateElement

/** Count the same ESTree nodes for expressions, binding patterns and embedded input. */
export function validateSyntaxBudget(
  ast: ExpressionNode | BindingPattern,
  options: JSParserOptions,
  _rootKind: 'expression' | 'binding',
): void {
  let nodeCount = 0

  const visit = (node: SyntaxNode, depth: number): void => {
    checkLimit('AST node count', ++nodeCount, options.maxAstNodes)
    checkLimit('AST depth', depth, options.maxAstDepth)
    checkLimit('AST depth', depth, MAX_TREE_DEPTH)

    switch (node.type) {
      case 'Literal':
      case 'Identifier':
      case 'TemplateElement':
      case 'TopicReference':
        return
      case 'ArrowFunctionExpression':
        for (const param of node.params) visit(param, depth + 1)
        visit(node.body, depth + 1)
        return
      case 'AssignmentExpression':
      case 'AssignmentPattern':
      case 'BinaryExpression':
      case 'LogicalExpression':
      case 'PipelineExpression':
        visit(node.left, depth + 1)
        visit(node.right, depth + 1)
        return
      case 'UpdateExpression':
      case 'UnaryExpression':
      case 'AwaitExpression':
      case 'RestElement':
      case 'SpreadElement':
        visit(node.argument, depth + 1)
        return
      case 'ConditionalExpression':
        visit(node.test, depth + 1)
        visit(node.consequent, depth + 1)
        visit(node.alternate, depth + 1)
        return
      case 'MemberExpression':
        visit(node.object, depth + 1)
        visit(node.property, depth + 1)
        return
      case 'CallExpression':
        checkLimit('call argument count', node.arguments.length, options.maxCallArguments)
        visit(node.callee, depth + 1)
        for (const argument of node.arguments) visit(argument, depth + 1)
        return
      case 'ChainExpression':
        visit(node.expression, depth + 1)
        return
      case 'ArrayExpression':
      case 'ArrayPattern':
        if (node.type === 'ArrayExpression') {
          checkLimit('array element count', node.elements.length, options.maxArrayElements)
        }
        for (const element of node.elements) {
          if (element) visit(element, depth + 1)
        }
        return
      case 'ObjectExpression':
      case 'ObjectPattern':
        if (node.type === 'ObjectExpression') {
          checkLimit('object property count', node.properties.length, options.maxObjectProperties)
        }
        for (const property of node.properties) visit(property, depth + 1)
        return
      case 'Property':
        visit(node.key, depth + 1)
        visit(node.value, depth + 1)
        return
      case 'TemplateLiteral':
        checkLimit(
          'template expression count',
          node.expressions.length,
          options.maxTemplateExpressions,
        )
        for (const quasi of node.quasis) visit(quasi, depth + 1)
        for (const expression of node.expressions) visit(expression, depth + 1)
        return
      case 'TaggedTemplateExpression':
        visit(node.tag, depth + 1)
        visit(node.quasi, depth + 1)
        return
      case 'SequenceExpression':
        for (const expression of node.expressions) visit(expression, depth + 1)
        return
    }
  }

  visit(ast, 1)
}
