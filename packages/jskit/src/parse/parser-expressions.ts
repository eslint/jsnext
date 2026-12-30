/**
 * @fileoverview The expression, pattern, function, and class grammar.
 */

import { CH_EQ, CH_GT } from "./chars.js";
import { TF_HAS_ESCAPE } from "./binary.js";
import { AFTER_JSX_EXPRESSION, isBindingNameKind } from "./parser-base.js";
import { decodeEscapes } from "./values.js";
import { TypeParser } from "./parser-types.js";
import {
	ACCESS_PRIVATE,
	ACCESS_PROTECTED,
	ACCESS_MASK,
	ACCESS_PUBLIC,
	ACCESS_SHIFT,
	LIT_STRING,
	IMPORT_PHASE_DEFER,
	IMPORT_PHASE_NONE,
	IMPORT_PHASE_SHIFT,
	IMPORT_PHASE_SOURCE,
	MKIND_CONSTRUCTOR,
	MKIND_GET,
	MKIND_INIT,
	MKIND_METHOD,
	MKIND_SET,
	MKIND_SHIFT,
	NF_ASYNC,
	NF_COMPUTED,
	NF_COMMA_AFTER_REST,
	NF_DECLARE,
	NF_DEFINITE,
	NF_DELEGATE,
	NF_EXPRESSION_BODY,
	NF_GENERATOR,
	NF_METHOD,
	NF_OPTIONAL,
	NF_OVERRIDE,
	NF_PARENTHESIZED,
	NF_PREFIX,
	NF_READONLY,
	IDWORD_SHIFT,
	NF_SHORTHAND,
	NF_STATIC,
	NODE_A,
	NODE_B,
	NODE_C,
	NODE_D,
	NODE_E,
	NODE_F,
	NODE_END,
	NODE_FLAGS,
	NODE_G,
	NODE_KIND,
	NODE_START,
	N_AccessorProperty,
	N_ArrayExpression,
	N_ArrayPattern,
	N_ArrowFunctionExpression,
	N_AssignmentExpression,
	N_AssignmentPattern,
	N_AwaitExpression,
	N_BinaryExpression,
	N_CallExpression,
	N_ChainExpression,
	N_ClassBody,
	N_ClassDeclaration,
	N_ClassExpression,
	N_ConditionalExpression,
	N_Decorator,
	N_Identifier,
	N_ImportExpression,
	N_Literal,
	N_LogicalExpression,
	N_MemberExpression,
	N_MetaProperty,
	N_MethodDefinition,
	N_NewExpression,
	N_ObjectExpression,
	N_ObjectPattern,
	N_Property,
	N_PropertyDefinition,
	N_RestElement,
	N_SequenceExpression,
	N_SpreadElement,
	N_StaticBlock,
	N_Super,
	N_TSAbstractAccessorProperty,
	N_TSAbstractMethodDefinition,
	N_TSAbstractPropertyDefinition,
	N_TSAsExpression,
	N_TSClassImplements,
	N_TSEmptyBodyFunctionExpression,
	N_TSInstantiationExpression,
	N_TSNonNullExpression,
	N_TSParameterProperty,
	N_TSSatisfiesExpression,
	N_TSTypeAssertion,
	N_TaggedTemplateExpression,
	N_TemplateLiteral,
	N_ThisExpression,
	N_UnaryExpression,
	N_UpdateExpression,
	N_YieldExpression,
	N_FunctionExpression,
} from "./node-kinds.js";
import {
	KIND_CONTINUES_EXPR,
	KIND_PRECEDENCE,
	T_ARROW,
	T_ASSIGN,
	T_ASSIGN_SLASH,
	T_AT,
	T_AMPAMP,
	T_BIGINT,
	T_BRACE_CLOSE,
	T_BRACE_OPEN,
	T_BRACKET_CLOSE,
	T_BRACKET_OPEN,
	T_COLON,
	T_COMMA,
	T_DOT,
	T_ELLIPSIS,
	T_EOF,
	T_GT,
	T_LT,
	T_MINUS,
	T_MINUS_MINUS,
	T_NOT,
	T_NUMBER,
	T_PAREN_CLOSE,
	T_PAREN_OPEN,
	T_PIPEPIPE,
	T_PLUS,
	T_PLUS_PLUS,
	T_PRIVATE_IDENT,
	T_QQ,
	T_QUESTION,
	T_QUESTION_DOT,
	T_SEMICOLON,
	T_SLASH,
	T_STAR,
	T_STARSTAR,
	T_STRING,
	T_TEMPLATE_FULL,
	T_TEMPLATE_HEAD,
	T_TEMPLATE_MIDDLE,
	T_TEMPLATE_TAIL,
	T_TILDE,
	T_abstract,
	T_accessor,
	T_as,
	T_async,
	T_await,
	T_class,
	T_const,
	T_declare,
	T_defer,
	T_delete,
	T_source,
	T_extends,
	T_function,
	T_get,
	T_implements,
	T_import,
	T_in,
	T_new,
	T_override,
	T_private,
	T_protected,
	T_public,
	T_readonly,
	KIND_IDWORD_CODES,
	T_satisfies,
	T_set,
	T_static,
	T_super,
	T_this,
	T_typeof,
	T_void,
	T_yield,
	isAssignmentKind,
	isIdentifierNameKind,
} from "./token-kinds.js";

/**
 * Adds the expression, pattern, function, and class grammar to the parser.
 */
export abstract class ExpressionParser extends TypeParser {
	/**
	 * The arrow function attempts that failed, by where they began and the
	 * context they were made in; see `speculateArrowFunction()`.
	 */
	private readonly failedArrows = new Set<number>();

	//-------------------------------------------------------------------------
	// Expressions
	//-------------------------------------------------------------------------

	/**
	 * Parses a comma-separated expression list as a single expression.
	 * @returns The index of the expression node.
	 */
	parseExpression(): number {
		const start = this.start;
		const first = this.parseAssignmentExpression();

		if (!this.at(T_COMMA)) {
			return first;
		}

		const node = this.writer.alloc(N_SequenceExpression, start);
		const mark = this.writer.startList();

		this.writer.pushList(first);

		while (this.eat(T_COMMA)) {
			this.writer.pushList(this.parseAssignmentExpression());
		}

		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses an assignment-level expression, which also covers arrow
	 * functions, `yield`, and conditional expressions.
	 * @param allowReturnType Whether an arrow here may have a return type
	 *      without a `:` after it; see the field of the same name.
	 * @returns The index of the expression node.
	 */
	parseAssignmentExpression(allowReturnType = true): number {
		const previous = this.allowReturnType;

		this.allowReturnType = allowReturnType;

		const expression = this.parseAssignmentOperand();

		this.allowReturnType = previous;

		return expression;
	}

	/**
	 * Does the work of `parseAssignmentExpression()` once the context is set.
	 * @returns The index of the expression node.
	 */
	private parseAssignmentOperand(): number {
		if (this.at(T_yield) && this.inGenerator) {
			return this.parseYieldExpression();
		}

		const start = this.start;
		const arrow = this.tryParseArrowFunction();

		if (arrow !== 0) {
			return arrow;
		}

		const left = this.parseConditionalExpression();

		if (!isAssignmentKind(this.kind)) {
			return left;
		}

		const operator = this.kind;
		const node = this.writer.alloc(N_AssignmentExpression, start);

		this.next();

		if (operator === T_ASSIGN) {
			this.toPattern(left);
		}

		this.writer.set(node, NODE_A, left);
		this.writer.set(
			node,
			NODE_B,
			this.parseAssignmentExpression(this.allowReturnType),
		);
		this.writer.set(node, NODE_C, operator);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses `yield` and `yield*`.
	 * @returns The index of the `YieldExpression` node.
	 */
	private parseYieldExpression(): number {
		const node = this.writer.alloc(N_YieldExpression, this.start);

		this.next();

		/*
		 * `yield [no LineTerminator here] *`. A newline between the two ends
		 * the `yield`, and the `*` on the next line begins nothing, so the
		 * parse fails there rather than here.
		 */
		if (!this.newlineBefore && this.eat(T_STAR)) {
			this.writer.addFlags(node, NF_DELEGATE);
			this.writer.set(
				node,
				NODE_A,
				this.parseAssignmentExpression(this.allowReturnType),
			);
		} else if (
			!this.canInsertSemicolon() &&
			this.atExpressionStart() &&
			KIND_CONTINUES_EXPR[this.kind] === 0
		) {
			this.writer.set(
				node,
				NODE_A,
				this.parseAssignmentExpression(this.allowReturnType),
			);
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses a conditional expression.
	 * @returns The index of the expression node.
	 */
	private parseConditionalExpression(): number {
		const start = this.start;
		const test = this.parseBinaryExpression(0);

		if (!this.at(T_QUESTION)) {
			return test;
		}

		const node = this.writer.alloc(N_ConditionalExpression, start);

		this.next();
		this.writer.set(node, NODE_A, test);

		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.writer.set(node, NODE_B, this.parseAssignmentExpression(false));
		this.allowIn = previousAllowIn;
		this.expect(T_COLON);
		this.writer.set(
			node,
			NODE_C,
			this.parseAssignmentExpression(this.allowReturnType),
		);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses binary operators using precedence climbing.
	 * @param minimumPrecedence The lowest binding power to accept.
	 * @returns The index of the expression node.
	 */
	private parseBinaryExpression(minimumPrecedence: number): number {
		const start = this.start;
		let left = this.parseUnaryExpression();

		for (;;) {
			const operator = this.kind;

			// `in` is banned in the head of a classic `for` statement.
			if (operator === T_in && !this.allowIn) {
				break;
			}

			const precedence = KIND_PRECEDENCE[operator];

			if (precedence === 0 || precedence <= minimumPrecedence) {
				break;
			}

			if (
				(operator === T_as || operator === T_satisfies) &&
				this.newlineBefore
			) {
				break;
			}

			if (operator === T_as || operator === T_satisfies) {
				const node = this.writer.alloc(
					operator === T_as
						? N_TSAsExpression
						: N_TSSatisfiesExpression,
					start,
				);

				this.next();
				this.writer.set(node, NODE_A, left);
				this.writer.set(node, NODE_B, this.parseType());
				left = this.writer.finish(node, this.lastEnd);
				continue;
			}

			const isLogical =
				operator === T_AMPAMP ||
				operator === T_PIPEPIPE ||
				operator === T_QQ;

			this.checkOperandMixing(left, operator);

			const node = this.writer.alloc(
				isLogical ? N_LogicalExpression : N_BinaryExpression,
				start,
			);

			this.next();
			this.writer.set(node, NODE_A, left);

			/*
			 * Exponentiation is right-associative, so its right operand is
			 * parsed at one step below its own precedence.
			 */
			const rightPrecedence =
				operator === T_STARSTAR ? precedence - 1 : precedence;
			const right = this.parseBinaryExpression(rightPrecedence);

			/*
			 * `??` is the one operator that has to look right as well. It
			 * binds as loosely as `||`, so `a || b ?? c` is caught on the
			 * left, but `&&` binds tighter and `a ?? b && c` puts the
			 * offending operator under the right operand instead.
			 */
			if (operator === T_QQ) {
				this.checkOperandMixing(right, operator);
			}

			this.writer.set(node, NODE_B, right);
			this.writer.set(node, NODE_C, operator);
			left = this.writer.finish(node, this.lastEnd);
		}

		return left;
	}

	/**
	 * Reports an operand an operator's grammar does not admit.
	 *
	 * Two productions ask for something narrower than the precedence table
	 * gives them, and both are about a reading that would be a guess.
	 * `ExponentiationExpression` takes an `UpdateExpression` on the left, so
	 * `-a ** b` has no parse — `(-a) ** b` and `-(a ** b)` are both plausible
	 * and the grammar refuses to pick. `CoalesceExpression` takes a
	 * `BitwiseORExpression` on either side, so `??` may not sit beside `||`
	 * or `&&` without parentheses for the same reason.
	 *
	 * Parentheses are what resolve both, which is why a parenthesized operand
	 * is always fine.
	 * @param operand The operand node index.
	 * @param operator The operator token kind it belongs to.
	 * @returns Nothing.
	 * @throws {ParseError} When the operand is one the production excludes.
	 */
	private checkOperandMixing(operand: number, operator: number): void {
		if ((this.writer.get(operand, NODE_FLAGS) & NF_PARENTHESIZED) !== 0) {
			return;
		}

		const kind = this.writer.get(operand, NODE_KIND);

		if (operator === T_STARSTAR) {
			if (kind === N_UnaryExpression || kind === N_AwaitExpression) {
				throw this.error(
					"A unary expression may not be the base of an exponentiation; parenthesize it.",
					this.writer.get(operand, NODE_START),
				);
			}

			return;
		}

		if (kind !== N_LogicalExpression) {
			return;
		}

		const inner = this.writer.get(operand, NODE_C);

		if (
			operator === T_QQ
				? inner === T_AMPAMP || inner === T_PIPEPIPE
				: (operator === T_AMPAMP || operator === T_PIPEPIPE) &&
					inner === T_QQ
		) {
			throw this.error(
				"'??' may not be mixed with '||' or '&&' without parentheses.",
				this.writer.get(operand, NODE_START),
			);
		}
	}

	/**
	 * Parses prefix operators and `await`.
	 * @returns The index of the expression node.
	 */
	private parseUnaryExpression(): number {
		const kind = this.kind;
		const start = this.start;

		switch (kind) {
			case T_NOT:
			case T_TILDE:
			case T_PLUS:
			case T_MINUS:
			case T_typeof:
			case T_void:
			case T_delete: {
				const node = this.writer.alloc(N_UnaryExpression, start);

				this.next();
				this.writer.set(node, NODE_A, this.parseUnaryExpression());
				this.writer.set(node, NODE_B, kind);
				this.writer.addFlags(node, NF_PREFIX);

				return this.writer.finish(node, this.lastEnd);
			}

			case T_PLUS_PLUS:
			case T_MINUS_MINUS: {
				const node = this.writer.alloc(N_UpdateExpression, start);

				this.next();
				this.writer.set(node, NODE_A, this.parseUnaryExpression());
				this.writer.set(node, NODE_B, kind);
				this.writer.addFlags(node, NF_PREFIX);

				return this.writer.finish(node, this.lastEnd);
			}

			/*
			 * Wherever `await` is an operator it is one unconditionally, and
			 * it always takes an operand — unlike `yield`, which may stand
			 * alone. So there is nothing to look ahead at: `await.x` and
			 * `await = 1` are errors here rather than a member expression and
			 * an assignment, and the places they are *not* errors are the
			 * places `inAsync` is false. That is the source type at the top
			 * level, which is why `parse()` has to be told it.
			 */
			case T_await:
				if (this.inAsync) {
					const node = this.writer.alloc(N_AwaitExpression, start);

					this.next();
					this.writer.set(node, NODE_A, this.parseUnaryExpression());

					return this.writer.finish(node, this.lastEnd);
				}

				break;

			case T_LT:
				return this.parseAngleBracketExpression();

			default:
				break;
		}

		return this.parsePostfixExpression();
	}

	/**
	 * Parses whatever a `<` in expression position turns out to introduce.
	 *
	 * It is either JSX or an old-style `<T>expr` type assertion, and the
	 * `jsx` option settles it without parsing: `true` reads it the way a
	 * `.tsx` file does, where the assertion spelling does not exist, and
	 * `false` reads it the way a `.ts` file does, where JSX does not.
	 * @returns The index of the expression node.
	 * @throws {ParseError} When the reading the option picked does not work.
	 */
	private parseAngleBracketExpression(): number {
		if (this.jsx) {
			return this.parseCallOrMemberExpression(
				false,
				this.parseJsxRoot(AFTER_JSX_EXPRESSION),
			);
		}

		return this.parseTypeAssertion();
	}

	/**
	 * Parses an old-style `<T>expr` type assertion.
	 * @returns The index of the `TSTypeAssertion` node.
	 */
	private parseTypeAssertion(): number {
		const node = this.writer.alloc(N_TSTypeAssertion, this.start);

		this.next();
		this.writer.set(node, NODE_A, this.parseType());

		if (!this.at(T_GT)) {
			this.tokenizer.reScanGreaterThan();
		}

		this.expect(T_GT);
		this.writer.set(node, NODE_B, this.parseUnaryExpression());

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses postfix `++` and `--`.
	 * @returns The index of the expression node.
	 */
	private parsePostfixExpression(): number {
		const start = this.start;
		const expression = this.parseCallOrMemberExpression(false);

		if (
			(this.at(T_PLUS_PLUS) || this.at(T_MINUS_MINUS)) &&
			!this.newlineBefore
		) {
			const node = this.writer.alloc(N_UpdateExpression, start);

			this.writer.set(node, NODE_A, expression);
			this.writer.set(node, NODE_B, this.kind);

			const end = this.end;

			this.next();

			return this.writer.finish(node, end);
		}

		return expression;
	}

	//-------------------------------------------------------------------------
	// Member and Call Expressions
	//-------------------------------------------------------------------------

	/**
	 * Parses member access, calls, tagged templates, and the TypeScript
	 * suffixes `!` and `<...>`.
	 * @param noCalls Whether call expressions are disallowed, which is the
	 *      case while parsing the callee of `new`.
	 * @param atom An already-parsed expression to continue from, or `0`.
	 * @param noComputed Whether `[...]` access is disallowed, which is the case
	 *      in a decorator: `@a[b]` is not a decorator naming `a[b]`, it is a
	 *      decorator naming `a` followed by something the grammar rejects.
	 * @returns The index of the expression node.
	 */
	private parseCallOrMemberExpression(
		noCalls: boolean,
		atom = 0,
		noComputed = false,
	): number {
		const start =
			atom === 0 ? this.start : this.writer.get(atom, NODE_START);
		let expression = atom === 0 ? this.parsePrimaryExpression() : atom;
		let optionalChain = false;

		for (;;) {
			const kind = this.kind;

			if (kind === T_DOT) {
				this.next();
				expression = this.finishMember(
					start,
					expression,
					this.at(T_PRIVATE_IDENT)
						? this.parsePrivateIdentifier()
						: this.parseIdentifierName(),
					false,
					false,
				);
				continue;
			}

			if (kind === T_QUESTION_DOT) {
				optionalChain = true;
				this.next();

				if (this.at(T_PAREN_OPEN)) {
					expression = this.finishCall(
						start,
						expression,
						true,
						noCalls,
					);
					continue;
				}

				/*
				 * A `<` here can only open a type argument list, since the
				 * grammar allows nothing else after `?.` that could begin
				 * with one. That is what makes this the only place type
				 * arguments are read outright rather than tried and rewound.
				 */
				if (this.at(T_LT)) {
					const typeArguments = this.parseTypeArguments();

					expression = this.finishCall(
						start,
						expression,
						true,
						noCalls,
						typeArguments,
					);
					continue;
				}

				if (this.at(T_BRACKET_OPEN)) {
					const previousAllowIn = this.allowIn;

					this.allowIn = true;
					this.next();

					const property = this.parseExpression();

					this.expect(T_BRACKET_CLOSE);
					this.allowIn = previousAllowIn;
					expression = this.finishMember(
						start,
						expression,
						property,
						true,
						true,
					);
					continue;
				}

				expression = this.finishMember(
					start,
					expression,
					this.at(T_PRIVATE_IDENT)
						? this.parsePrivateIdentifier()
						: this.parseIdentifierName(),
					false,
					true,
				);
				continue;
			}

			if (kind === T_BRACKET_OPEN) {
				if (noComputed) {
					break;
				}

				const previousAllowIn = this.allowIn;

				this.allowIn = true;
				this.next();

				const property = this.parseExpression();

				this.expect(T_BRACKET_CLOSE);
				this.allowIn = previousAllowIn;
				expression = this.finishMember(
					start,
					expression,
					property,
					true,
					false,
				);
				continue;
			}

			if (kind === T_PAREN_OPEN && !noCalls) {
				expression = this.finishCall(start, expression, false, noCalls);
				continue;
			}

			if (kind === T_NOT && !this.newlineBefore) {
				const node = this.writer.alloc(N_TSNonNullExpression, start);
				const end = this.end;

				this.tokenizer.markPostfixNot();
				this.next();
				this.writer.set(node, NODE_A, expression);
				expression = this.writer.finish(node, end);
				continue;
			}

			if (kind === T_TEMPLATE_FULL || kind === T_TEMPLATE_HEAD) {
				const node = this.writer.alloc(
					N_TaggedTemplateExpression,
					start,
				);

				this.writer.set(node, NODE_A, expression);
				this.writer.set(node, NODE_B, this.parseTemplateLiteral());
				expression = this.writer.finish(node, this.lastEnd);
				continue;
			}

			if (kind === T_LT) {
				const typeArguments = this.tryParseTypeArgumentsInExpression();

				if (typeArguments === 0) {
					break;
				}

				if (this.at(T_PAREN_OPEN) && !noCalls) {
					expression = this.finishCall(
						start,
						expression,
						false,
						noCalls,
						typeArguments,
					);
					continue;
				}

				if (this.at(T_TEMPLATE_FULL) || this.at(T_TEMPLATE_HEAD)) {
					const node = this.writer.alloc(
						N_TaggedTemplateExpression,
						start,
					);

					this.writer.set(node, NODE_A, expression);
					this.writer.set(node, NODE_B, this.parseTemplateLiteral());
					this.writer.set(node, NODE_C, typeArguments);
					expression = this.writer.finish(node, this.lastEnd);
					continue;
				}

				const node = this.writer.alloc(
					N_TSInstantiationExpression,
					start,
				);

				this.writer.set(node, NODE_A, expression);
				this.writer.set(node, NODE_B, typeArguments);
				expression = this.writer.finish(node, this.lastEnd);
				continue;
			}

			break;
		}

		if (optionalChain) {
			const node = this.writer.alloc(N_ChainExpression, start);

			this.writer.set(node, NODE_A, expression);

			return this.writer.finish(
				node,
				this.writer.get(expression, NODE_END),
			);
		}

		return expression;
	}

	/**
	 * Builds a `MemberExpression` node.
	 * @param start The offset at which the whole expression began.
	 * @param object The object being accessed.
	 * @param property The property node.
	 * @param computed Whether the access used brackets.
	 * @param optional Whether the access used `?.`.
	 * @returns The index of the `MemberExpression` node.
	 */
	protected finishMember(
		start: number,
		object: number,
		property: number,
		computed: boolean,
		optional: boolean,
	): number {
		const node = this.writer.alloc(N_MemberExpression, start);

		this.writer.set(node, NODE_A, object);
		this.writer.set(node, NODE_B, property);

		if (computed) {
			this.writer.addFlags(node, NF_COMPUTED);
		}

		if (optional) {
			this.writer.addFlags(node, NF_OPTIONAL);
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Builds a `CallExpression` node from the argument list that follows.
	 * @param start The offset at which the whole expression began.
	 * @param callee The expression being called.
	 * @param optional Whether the call used `?.()`.
	 * @param noCalls Whether calls are disallowed in this position.
	 * @param typeArguments A type argument list node, or `0`.
	 * @returns The index of the `CallExpression` node.
	 * @throws {ParseError} When a call is not allowed here.
	 */
	private finishCall(
		start: number,
		callee: number,
		optional: boolean,
		noCalls: boolean,
		typeArguments = 0,
	): number {
		if (noCalls) {
			throw this.unexpected();
		}

		const node = this.writer.alloc(N_CallExpression, start);

		this.writer.set(node, NODE_A, callee);
		this.writer.set(node, NODE_B, this.parseArguments());
		this.writer.set(node, NODE_C, typeArguments);

		if (optional) {
			this.writer.addFlags(node, NF_OPTIONAL);
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses a parenthesized argument list.
	 * @returns A list handle holding the argument nodes.
	 */
	private parseArguments(): number {
		const mark = this.writer.startList();
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.expect(T_PAREN_OPEN);

		while (!this.at(T_PAREN_CLOSE) && !this.at(T_EOF)) {
			if (this.at(T_ELLIPSIS)) {
				const spread = this.writer.alloc(N_SpreadElement, this.start);

				this.next();
				this.writer.set(
					spread,
					NODE_A,
					this.parseAssignmentExpression(),
				);
				this.writer.pushList(this.writer.finish(spread, this.lastEnd));
			} else {
				this.writer.pushList(this.parseAssignmentExpression());
			}

			if (!this.eat(T_COMMA)) {
				break;
			}
		}

		this.expect(T_PAREN_CLOSE);
		this.allowIn = previousAllowIn;

		return this.writer.endList(mark);
	}

	/**
	 * Tries to read a `<...>` type argument list in an expression position.
	 * @returns The instantiation node index, or `0` when the `<` was a
	 *      less-than operator after all.
	 */
	private tryParseTypeArgumentsInExpression(): number {
		/*
		 * In JavaScript there are no type arguments to find, and the `<` is a
		 * comparison however the rest of the line reads. Speculating anyway
		 * would turn `f < A, B > (a + b)` — two comparisons, and valid
		 * JavaScript — into a call with explicit type arguments.
		 */
		if (this.dialect === "js") {
			return 0;
		}

		const state = this.tokenizer.save();
		const snapshot = this.writer.mark();

		this.tokenizer.backtracking++;

		try {
			const typeArguments = this.parseTypeArguments();
			const following = this.kind;

			/*
			 * A type argument list in an expression only makes sense when it
			 * is followed by a call, a tagged template, or a token that
			 * cannot *begin* an expression — which is what makes the reading
			 * unambiguous, since the comparison it would otherwise be needs
			 * an operand after the `>`. `KIND_CONTINUES_EXPR` is that set,
			 * and it already covers `?.` (the arguments belong to the call
			 * the optional link introduces, as in `f<string>?.()`), the
			 * binary operators — `as` and `satisfies` among them — and every
			 * closer.
			 *
			 * `.` is left out of that set because it is what separates an
			 * instantiation expression from a property access: `f<A>.b` is
			 * TS1477, "an instantiation expression cannot be followed by a
			 * property access", and `(f<A>).b` is how it is written instead.
			 * `<`, `+`, and `-` need no exclusion: each can start an
			 * expression, so none of them is in the set to begin with.
			 *
			 * `closerIsSplit` covers the rest. Closing the list splits a
			 * longer operator down to its first `>`, which is right inside a
			 * type but not here: `a<b>>>c` is a shift and `a<b>=c` is a
			 * comparison, and in both the `>` was never a token of its own.
			 * TypeScript declines those, along with any token beginning with
			 * `>` that follows after a space.
			 */
			const nextChar = this.source.charCodeAt(this.start);
			const closerIsSplit =
				nextChar === CH_GT ||
				(nextChar === CH_EQ && this.start === this.lastEnd);

			if (
				!closerIsSplit &&
				(following === T_PAREN_OPEN ||
					following === T_TEMPLATE_FULL ||
					following === T_TEMPLATE_HEAD ||
					(following !== T_DOT &&
						KIND_CONTINUES_EXPR[following] !== 0))
			) {
				return typeArguments;
			}
		} catch {
			// Fall through and treat the `<` as a comparison operator.
		} finally {
			this.tokenizer.backtracking--;
		}

		this.writer.rewind(snapshot);
		this.tokenizer.restore(state);

		return 0;
	}

	//-------------------------------------------------------------------------
	// Primary Expressions
	//-------------------------------------------------------------------------

	/**
	 * Determines whether an expression can begin at the current token.
	 * @returns `true` when the current token can start an expression.
	 */
	protected atExpressionStart(): boolean {
		const kind = this.kind;

		switch (kind) {
			case T_SEMICOLON:
			case T_PAREN_CLOSE:
			case T_BRACKET_CLOSE:
			case T_BRACE_CLOSE:
			case T_COMMA:
			case T_COLON:
			case T_EOF:
				return false;

			default:
				return true;
		}
	}

	/**
	 * Parses the innermost form of an expression.
	 * @returns The index of the expression node.
	 * @throws {ParseError} When no expression can start here.
	 */
	private parsePrimaryExpression(): number {
		const kind = this.kind;
		const start = this.start;

		switch (kind) {
			case T_this: {
				const node = this.writer.alloc(N_ThisExpression, start);
				const end = this.end;

				this.next();

				return this.writer.finish(node, end);
			}

			case T_super: {
				const node = this.writer.alloc(N_Super, start);
				const end = this.end;

				this.next();

				return this.writer.finish(node, end);
			}

			case T_BRACKET_OPEN:
				return this.parseArrayLiteral();

			case T_BRACE_OPEN:
				return this.parseObjectLiteral();

			case T_function:
				return this.parseFunctionExpression(start, false);

			case T_class:
				return this.parseClass(N_ClassExpression, 0);

			case T_AT: {
				/*
				 * A class expression may be decorated too, and unlike the
				 * declaration form there is no `export` for the decorators to
				 * sit outside of, so they widen the class itself.
				 */
				const decorators = this.parseDecorators();

				return this.parseClass(N_ClassExpression, decorators, start);
			}

			case T_new:
				return this.parseNewExpression();

			case T_TEMPLATE_FULL:
			case T_TEMPLATE_HEAD:
				return this.parseTemplateLiteral();

			case T_PAREN_OPEN:
				return this.parseParenthesizedExpression();

			case T_import:
				return this.parseImportExpression();

			case T_async:
				return this.parseAsyncExpression();

			case T_PRIVATE_IDENT:
				return this.parsePrivateIdentifier();

			case T_SLASH:
			case T_ASSIGN_SLASH: {
				/*
				 * A `/` where an expression has to begin is the start of a
				 * regular expression, whatever the tokenizer decided: the goal
				 * symbol here is `InputElementRegExp`, which has no division
				 * punctuator in it at all. The tokenizer chooses between the
				 * two goals from the token before this one, and the token
				 * before can be the end of a statement that an automatic
				 * semicolon closed — `debugger` on one line and `/re/` on the
				 * next.
				 */
				this.tokenizer.reScanAsRegExp();

				return this.parseLiteral();
			}

			default:
				if (this.atLiteral()) {
					return this.parseLiteral();
				}

				if (isIdentifierNameKind(kind)) {
					return this.parseIdentifier();
				}

				throw this.unexpected();
		}
	}

	/**
	 * Parses expressions that begin with the word `async`, which may be an
	 * ordinary identifier, an async function, or an async arrow.
	 * @returns The index of the expression node.
	 */
	private parseAsyncExpression(): number {
		const start = this.start;
		const state = this.tokenizer.save();

		this.next();

		if (this.at(T_function) && !this.newlineBefore) {
			return this.parseFunctionExpression(start, true);
		}

		if (!this.newlineBefore) {
			// `async x => ...`
			if (this.atBindingName() && this.peekIsArrow()) {
				return this.parseArrowFromSingleParameter(start, true);
			}

			if (this.at(T_PAREN_OPEN)) {
				if (this.parenthesizedIsFollowedByArrow()) {
					return this.parseArrowFunction(start, true);
				}

				if (this.kindAfterMatchingParen() === T_COLON) {
					const arrow = this.speculateArrowFunction(start, true);

					if (arrow !== 0) {
						return arrow;
					}
				}
			} else if (this.at(T_LT)) {
				const arrow = this.speculateArrowFunction(start, true);

				if (arrow !== 0) {
					return arrow;
				}
			}
		}

		// `async` turned out to be an ordinary identifier after all.
		this.tokenizer.restore(state);

		return this.parseIdentifier();
	}

	/**
	 * Looks ahead one token to see whether an arrow follows.
	 * @returns `true` when the next token is `=>`.
	 */
	private peekIsArrow(): boolean {
		return (
			this.tokenizer.peek() === T_ARROW &&
			!this.tokenizer.peekNewlineBefore
		);
	}

	/**
	 * Parses an array literal, including holes and spread elements.
	 * @returns The index of the `ArrayExpression` node.
	 */
	private parseArrayLiteral(): number {
		const node = this.writer.alloc(N_ArrayExpression, this.start);
		const mark = this.writer.startList();

		/*
		 * Every bracketed construct restores `in` as an operator. The `for`
		 * head that took it away only reaches its own top-level operators, so
		 * `for (a[b in c] of d)` is a member access on the result of `b in c`,
		 * not a syntax error. The same three lines appear at each of the
		 * constructs that bracket an expression.
		 */
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.next();

		while (!this.at(T_BRACKET_CLOSE) && !this.at(T_EOF)) {
			if (this.at(T_COMMA)) {
				// An elision produces a null element.
				this.writer.pushList(0);
				this.next();
				continue;
			}

			const isRest = this.at(T_ELLIPSIS);

			if (isRest) {
				const spread = this.writer.alloc(N_SpreadElement, this.start);

				this.next();
				this.writer.set(
					spread,
					NODE_A,
					this.parseAssignmentExpression(),
				);
				this.writer.pushList(this.writer.finish(spread, this.lastEnd));
			} else {
				this.writer.pushList(this.parseAssignmentExpression());
			}

			if (!this.eat(T_COMMA)) {
				break;
			}

			if (isRest) {
				this.writer.addFlags(node, NF_COMMA_AFTER_REST);
			}
		}

		this.expect(T_BRACKET_CLOSE);
		this.allowIn = previousAllowIn;
		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses an object literal.
	 * @returns The index of the `ObjectExpression` node.
	 */
	private parseObjectLiteral(): number {
		const node = this.writer.alloc(N_ObjectExpression, this.start);
		const mark = this.writer.startList();
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.enterBrace(false);

		while (!this.at(T_BRACE_CLOSE) && !this.at(T_EOF)) {
			const isRest = this.at(T_ELLIPSIS);

			this.writer.pushList(this.parseObjectMember());

			if (!this.eat(T_COMMA)) {
				break;
			}

			if (isRest) {
				this.writer.addFlags(node, NF_COMMA_AFTER_REST);
			}
		}

		this.expect(T_BRACE_CLOSE);
		this.allowIn = previousAllowIn;
		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses one member of an object literal.
	 * @returns The index of the member node.
	 */
	private parseObjectMember(): number {
		const start = this.start;

		if (this.at(T_ELLIPSIS)) {
			const node = this.writer.alloc(N_SpreadElement, start);

			this.next();
			this.writer.set(node, NODE_A, this.parseAssignmentExpression());

			return this.writer.finish(node, this.lastEnd);
		}

		let isAsync = false;
		let isGenerator = false;
		let methodKind = MKIND_INIT;

		if (this.at(T_async) && this.nextStartsPropertyName(false)) {
			this.next();
			isAsync = true;
		}

		if (this.eat(T_STAR)) {
			isGenerator = true;
		}

		if (
			!isAsync &&
			!isGenerator &&
			(this.at(T_get) || this.at(T_set)) &&
			this.nextStartsPropertyName()
		) {
			methodKind = this.at(T_get) ? MKIND_GET : MKIND_SET;
			this.next();
		}

		const node = this.writer.alloc(N_Property, start);
		const computed = this.at(T_BRACKET_OPEN);

		/*
		 * Recorded before the key is read, because shorthand reuses the key as
		 * the reference and by then the flags describe the token after it.
		 */
		const keyStart = this.start;
		const keyEnd = this.end;
		const keyEscaped = (this.tokenizer.flags & TF_HAS_ESCAPE) !== 0;
		const key = this.parsePropertyName();

		if (computed) {
			this.writer.addFlags(node, NF_COMPUTED);
		}

		this.writer.set(node, NODE_A, key);

		if (methodKind !== MKIND_INIT) {
			this.writer.addFlags(node, methodKind << MKIND_SHIFT);
			this.writer.set(node, NODE_B, this.parseMethodValue(false, false));

			return this.writer.finish(node, this.lastEnd);
		}

		if (isAsync || isGenerator || this.at(T_PAREN_OPEN) || this.at(T_LT)) {
			this.writer.addFlags(node, NF_METHOD);
			this.writer.set(
				node,
				NODE_B,
				this.parseMethodValue(isAsync, isGenerator),
			);

			return this.writer.finish(node, this.lastEnd);
		}

		if (this.eat(T_COLON)) {
			this.writer.set(node, NODE_B, this.parseAssignmentExpression());

			return this.writer.finish(node, this.lastEnd);
		}

		/*
		 * Shorthand, optionally with a default value in a pattern position.
		 * The key was read as a property name, where any word goes, but
		 * shorthand makes it the reference too — so a reserved word spelled
		 * with an escape is an error here and not two characters earlier.
		 */
		this.writer.addFlags(node, NF_SHORTHAND);

		if (keyEscaped) {
			this.checkEscapedWord(keyStart, keyEnd);
		}

		if (this.at(T_ASSIGN)) {
			const pattern = this.writer.alloc(N_AssignmentPattern, start);

			this.next();
			this.writer.set(pattern, NODE_A, key);
			this.writer.set(pattern, NODE_B, this.parseAssignmentExpression());
			this.writer.set(
				node,
				NODE_B,
				this.writer.finish(pattern, this.lastEnd),
			);
		} else {
			this.writer.set(node, NODE_B, key);
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses the function that implements a method or accessor.
	 * @param isAsync Whether the method was marked `async`.
	 * @param isGenerator Whether the method was marked with `*`.
	 * @returns The index of the `FunctionExpression` node.
	 */
	private parseMethodValue(isAsync: boolean, isGenerator: boolean): number {
		const node = this.writer.alloc(N_FunctionExpression, this.start);

		this.writer.set(node, NODE_D, this.tryParseTypeParameters());
		this.writer.set(
			node,
			NODE_B,
			this.parseParameterList(isAsync, isGenerator),
		);
		this.writer.set(node, NODE_E, this.tryParseTypeAnnotation());

		if (isAsync) {
			this.writer.addFlags(node, NF_ASYNC);
		}

		if (isGenerator) {
			this.writer.addFlags(node, NF_GENERATOR);
		}

		if (this.at(T_BRACE_OPEN)) {
			this.writer.set(
				node,
				NODE_C,
				this.parseFunctionBody(isAsync, isGenerator),
			);
		} else {
			// A method without a body is an overload signature.
			this.writer.retype(node, N_TSEmptyBodyFunctionExpression);
			this.semicolon();
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Determines whether a property name follows the current token.
	 * @param allowNewline Whether a line terminator may come between the two.
	 *      Only `async` forbids one, so `({ get\n x() {} })` is an ordinary
	 *      getter while `({ async\n x() {} })` is not a method at all.
	 * @returns `true` when the next token can start a property name.
	 */
	private nextStartsPropertyName(allowNewline = true): boolean {
		const state = this.tokenizer.save();

		this.next();

		const kind = this.kind;
		const result =
			(isIdentifierNameKind(kind) ||
				kind === T_STRING ||
				kind === T_NUMBER ||
				kind === T_BRACKET_OPEN ||
				kind === T_PRIVATE_IDENT ||
				kind === T_STAR) &&
			(allowNewline || !this.newlineBefore);

		this.tokenizer.restore(state);

		return result;
	}

	/**
	 * Parses a property name, which may be computed.
	 * @returns The index of the key node.
	 */
	protected parsePropertyName(): number {
		if (this.at(T_BRACKET_OPEN)) {
			const previousAllowIn = this.allowIn;

			this.allowIn = true;
			this.next();

			const key = this.parseAssignmentExpression();

			this.expect(T_BRACKET_CLOSE);
			this.allowIn = previousAllowIn;

			return key;
		}

		if (this.at(T_STRING) || this.at(T_NUMBER) || this.at(T_BIGINT)) {
			return this.parseLiteral();
		}

		if (this.at(T_PRIVATE_IDENT)) {
			return this.parsePrivateIdentifier();
		}

		return this.parseIdentifierName();
	}

	/**
	 * Parses a template literal.
	 * @returns The index of the `TemplateLiteral` node.
	 */
	private parseTemplateLiteral(): number {
		const node = this.writer.alloc(N_TemplateLiteral, this.start);
		const mark = this.writer.startList();
		const previousAllowIn = this.allowIn;

		this.allowIn = true;

		if (this.at(T_TEMPLATE_FULL)) {
			this.writer.pushList(this.parseTemplateElement(true));
		} else {
			this.writer.pushList(this.parseTemplateElement(false));

			for (;;) {
				this.writer.pushList(this.parseExpression());

				if (this.at(T_TEMPLATE_TAIL)) {
					this.writer.pushList(this.parseTemplateElement(true));
					break;
				}

				if (!this.at(T_TEMPLATE_MIDDLE)) {
					throw this.unexpected();
				}

				this.writer.pushList(this.parseTemplateElement(false));
			}
		}

		this.allowIn = previousAllowIn;

		const [quasis, expressions] = this.writer.endInterleavedLists(mark);

		this.writer.set(node, NODE_A, quasis);
		this.writer.set(node, NODE_B, expressions);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses `new X(...)` and `new.target`.
	 * @returns The index of the expression node.
	 */
	private parseNewExpression(): number {
		const start = this.start;
		const meta = this.parseWordAsIdentifier();

		if (this.at(T_DOT)) {
			const node = this.writer.alloc(N_MetaProperty, start);

			this.next();
			this.writer.set(node, NODE_A, meta);
			this.writer.set(node, NODE_B, this.parseIdentifierName());

			return this.writer.finish(node, this.lastEnd);
		}

		/*
		 * `new` takes a `MemberExpression`, and `import(...)` is a
		 * `CallExpression` — there is no production that joins the two, and
		 * no tree to build for the pair. Parentheses give the call back its
		 * own expression, so `new (import(""))` is a different reading and a
		 * legal one; `import.meta.Foo` is a member access and legal too,
		 * which is why this looks past the word for the `(`. A phase import
		 * such as `import.defer("")` is the same call with a word between.
		 */
		if (this.at(T_import)) {
			const importStart = this.start;
			const state = this.tokenizer.save();

			this.next();

			const isCall =
				this.at(T_PAREN_OPEN) ||
				(this.at(T_DOT) &&
					this.importCallPhase() !== IMPORT_PHASE_NONE);

			this.tokenizer.restore(state);

			if (isCall) {
				throw this.error(
					"'new' cannot be applied to a dynamic import.",
					importStart,
				);
			}
		}

		const node = this.writer.alloc(N_NewExpression, start);
		const callee = this.parseCallOrMemberExpression(true);

		/*
		 * A callee parsed without its call arguments swallows a type argument
		 * list as an instantiation expression, because `Array<V>` on its own
		 * is one. Under `new` it is not: the type arguments belong to the
		 * `new` itself, so the wrapper is unwrapped again here and discarded —
		 * its slots still name the callee and the type arguments, and a record
		 * that is no longer in the tree must not go on claiming them.
		 */
		if (
			this.writer.get(callee, NODE_KIND) === N_TSInstantiationExpression
		) {
			this.writer.set(node, NODE_A, this.writer.get(callee, NODE_A));
			this.writer.set(node, NODE_C, this.writer.get(callee, NODE_B));
			this.writer.discard(callee);
		} else {
			this.writer.set(node, NODE_A, callee);

			if (this.at(T_LT)) {
				/*
				 * Tried rather than read outright, for the same reason as in
				 * a call: `new f < A > c` is two comparisons in both
				 * dialects, so the type arguments only count when something
				 * that continues a `new` follows them.
				 */
				const typeArguments = this.tryParseTypeArgumentsInExpression();

				if (typeArguments !== 0) {
					this.writer.set(node, NODE_C, typeArguments);
				}
			}
		}

		if (this.at(T_PAREN_OPEN)) {
			this.writer.set(node, NODE_B, this.parseArguments());
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Decides whether the `.` after `import` begins a phase import call, as
	 * in `import.defer("m")` or `import.source("m")`, and which phase it
	 * names.
	 *
	 * The phase and the `(` together are the call. Without the parentheses
	 * `import.defer` is a meta-property, and one `import` does not have,
	 * which is `validate()`'s to report; an escaped word names no phase.
	 * @returns The phase, or `IMPORT_PHASE_NONE` when the `.` begins a
	 *      meta-property instead.
	 */
	private importCallPhase(): number {
		const state = this.tokenizer.save();

		this.next();

		let phase = IMPORT_PHASE_NONE;

		if (this.at(T_defer)) {
			phase = IMPORT_PHASE_DEFER;
		} else if (this.at(T_source)) {
			phase = IMPORT_PHASE_SOURCE;
		}

		if (phase !== IMPORT_PHASE_NONE) {
			this.next();

			if (!this.at(T_PAREN_OPEN)) {
				phase = IMPORT_PHASE_NONE;
			}
		}

		this.tokenizer.restore(state);

		return phase;
	}

	/**
	 * Parses `import(...)`, a phase import — `import.defer(...)` or
	 * `import.source(...)` — and `import.meta`.
	 * @returns The index of the expression node.
	 */
	private parseImportExpression(): number {
		const start = this.start;
		const meta = this.parseWordAsIdentifier();
		const phase = this.at(T_DOT)
			? this.importCallPhase()
			: IMPORT_PHASE_NONE;

		if (this.at(T_DOT) && phase === IMPORT_PHASE_NONE) {
			const node = this.writer.alloc(N_MetaProperty, start);

			this.next();
			this.writer.set(node, NODE_A, meta);
			this.writer.set(node, NODE_B, this.parseIdentifierName());

			return this.writer.finish(node, this.lastEnd);
		}

		const node = this.writer.alloc(N_ImportExpression, start);

		if (phase !== IMPORT_PHASE_NONE) {
			// The `.` and the phase word; the `(` is next.
			this.next();
			this.next();
			this.writer.addFlags(node, phase << IMPORT_PHASE_SHIFT);
		}

		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.expect(T_PAREN_OPEN);
		this.writer.set(node, NODE_A, this.parseAssignmentExpression());

		if (this.eat(T_COMMA) && !this.at(T_PAREN_CLOSE)) {
			this.writer.set(node, NODE_B, this.parseAssignmentExpression());
			this.eat(T_COMMA);
		}

		this.expect(T_PAREN_CLOSE);
		this.allowIn = previousAllowIn;

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses a parenthesized expression or sequence.
	 * @returns The index of the expression node.
	 */
	private parseParenthesizedExpression(): number {
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.next();

		const inner = this.parseExpression();

		this.expect(T_PAREN_CLOSE);
		this.allowIn = previousAllowIn;
		this.writer.addFlags(inner, NF_PARENTHESIZED);

		return inner;
	}

	//-------------------------------------------------------------------------
	// Arrow Functions
	//-------------------------------------------------------------------------

	/**
	 * Tries to parse an arrow function at the current position.
	 * @returns The node index, or `0` when this is not an arrow function.
	 */
	private tryParseArrowFunction(): number {
		const kind = this.kind;
		const start = this.start;

		/*
		 * `async` is a binding name like any other when a `=>` follows it
		 * directly: `async => async` is an ordinary arrow whose parameter
		 * happens to be called `async`. Every other use of it — `async x => x`,
		 * `async () => {}`, `async function` — has something between the two,
		 * so it falls through to `parseAsyncExpression()` below.
		 */
		if (this.atBindingName() && this.peekIsArrow()) {
			return this.parseArrowFromSingleParameter(start, false);
		}

		if (kind === T_PAREN_OPEN) {
			/*
			 * Finding the matching `)` means scanning everything in between,
			 * so one token of lookahead rules out the common cases first. A
			 * parenthesized JSX element is the one that matters: without this
			 * check, every `return (<div>...</div>)` would rescan its whole
			 * subtree looking for an arrow that cannot be there.
			 */
			if (!this.nextCanStartParameterList()) {
				return 0;
			}

			if (this.parenthesizedIsFollowedByArrow()) {
				return this.parseArrowFunction(start, false);
			}

			// A return type annotation hides the arrow behind a type.
			if (this.kindAfterMatchingParen() === T_COLON) {
				return this.speculateArrowFunction(start, false);
			}

			return 0;
		}

		if (kind === T_LT) {
			/*
			 * In JSX mode a `<` is an element unless it is spelled one of the
			 * ways an element cannot be, which is how a `.tsx` file keeps
			 * generic arrows: `<T,>() => x`, `<T extends U>() => x`, and
			 * `<T = U>() => x` are arrows, and `<T>() => x` is an unclosed
			 * element. Two tokens of lookahead read the spelling, so the
			 * elements that make up the bulk of a JSX file skip the arrow
			 * attempt entirely.
			 */
			if (this.jsx && !this.atTsxGenericArrow()) {
				return 0;
			}

			return this.speculateArrowFunction(start, false);
		}

		return 0;
	}

	/**
	 * Determines whether a `<` begins a generic arrow under JSX rules, where
	 * only the unambiguous `<T,>`, `<T extends ...>`, and `<T = ...>`
	 * spellings do.
	 * @returns `true` when the type parameter list cannot be an element.
	 */
	private atTsxGenericArrow(): boolean {
		const state = this.tokenizer.save();
		let result = false;

		this.tokenizer.backtracking++;

		try {
			this.next();

			// TypeScript 5's `const` modifier may precede the name.
			if (this.at(T_const)) {
				this.next();
			}

			if (this.atBindingName()) {
				this.next();
				result =
					this.at(T_COMMA) || this.at(T_extends) || this.at(T_ASSIGN);
			}
		} catch {
			/*
			 * The lookahead scans with the ordinary tokenizer, and what
			 * follows a `<` in a JSX file does not have to scan as
			 * JavaScript. Whatever it was, it was not `<T,` or `<T extends`,
			 * so the element parse decides what to say about it.
			 */
			result = false;
		} finally {
			this.tokenizer.backtracking--;
		}

		this.tokenizer.restore(state);

		return result;
	}

	/**
	 * Determines whether the token after the current `(` could begin a
	 * parameter list.
	 * @returns `true` when an arrow function is still possible.
	 */
	private nextCanStartParameterList(): boolean {
		const kind = this.tokenizer.peek();

		return (
			isBindingNameKind(kind) ||
			kind === T_PAREN_CLOSE ||
			kind === T_BRACE_OPEN ||
			kind === T_BRACKET_OPEN ||
			kind === T_ELLIPSIS ||
			kind === T_this ||
			kind === T_AT
		);
	}

	/**
	 * Attempts a full arrow function parse, undoing it on failure.
	 *
	 * A failure is remembered. An abandoned arrow's body is usually read again
	 * as part of something else, and without the memory each arrow nested in
	 * it would be tried twice per level: exponential in
	 * `a ? (b) : c => d ? (e) : f => ...`.
	 * @param start The offset at which the arrow function would begin.
	 * @param isAsync Whether the arrow was preceded by `async`.
	 * @returns The node index, or `0` when the attempt failed.
	 */
	private speculateArrowFunction(start: number, isAsync: boolean): number {
		// Everything besides the text that the attempt's outcome depends on.
		const key =
			start * 16 +
			(this.allowReturnType ? 8 : 0) +
			(this.allowIn ? 4 : 0) +
			(this.inAsync ? 2 : 0) +
			(this.inGenerator ? 1 : 0);

		if (this.failedArrows.has(key)) {
			return 0;
		}

		const arrow = this.speculate(() =>
			this.parseArrowFunction(start, isAsync),
		);

		if (arrow === 0) {
			this.failedArrows.add(key);
		}

		return arrow;
	}

	/**
	 * Parses an arrow function whose parameters are parenthesized.
	 * @param start The offset at which the arrow function begins.
	 * @param isAsync Whether the arrow was preceded by `async`.
	 * @returns The index of the `ArrowFunctionExpression` node.
	 */
	private parseArrowFunction(start: number, isAsync: boolean): number {
		const node = this.writer.alloc(N_ArrowFunctionExpression, start);

		this.writer.set(node, NODE_D, this.tryParseTypeParameters());
		this.writer.set(node, NODE_B, this.parseParameterList());

		const returnType = this.tryParseTypeAnnotation();
		const needsColon = returnType !== 0 && !this.allowReturnType;

		/*
		 * In JavaScript the `:` can only be the conditional's, and committing
		 * to it is what reads `a ? b ? (c) : d => e : f` correctly: there a
		 * `:` does follow the arrow, and it belongs to the outer conditional.
		 */
		if (needsColon && this.dialect === "js") {
			throw this.unexpected();
		}

		this.writer.set(node, NODE_E, returnType);
		this.expect(T_ARROW);
		this.finishArrowBody(node, isAsync);

		if (needsColon && !this.at(T_COLON)) {
			throw this.unexpected();
		}

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses an arrow function with a single unparenthesized parameter.
	 * @param start The offset at which the arrow function begins.
	 * @param isAsync Whether the arrow was preceded by `async`.
	 * @returns The index of the `ArrowFunctionExpression` node.
	 */
	private parseArrowFromSingleParameter(
		start: number,
		isAsync: boolean,
	): number {
		const node = this.writer.alloc(N_ArrowFunctionExpression, start);

		this.writer.set(
			node,
			NODE_B,
			this.writer.singletonList(this.parseIdentifier()),
		);
		this.expect(T_ARROW);
		this.finishArrowBody(node, isAsync);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses the body of an arrow function.
	 * @param node The arrow function node being built.
	 * @param isAsync Whether the arrow was preceded by `async`.
	 * @returns Nothing.
	 */
	private finishArrowBody(node: number, isAsync: boolean): void {
		if (isAsync) {
			this.writer.addFlags(node, NF_ASYNC);
		}

		const previousAsync = this.inAsync;
		const previousGenerator = this.inGenerator;

		this.inAsync = isAsync;
		this.inGenerator = false;
		this.tokenizer.inAsync = isAsync;
		this.tokenizer.inGenerator = false;

		if (this.at(T_BRACE_OPEN)) {
			/*
			 * An arrow's block body keeps the statement reading, matching
			 * `espree`: `() => {} / 2` is an unterminated regular expression
			 * to both, not a division.
			 */
			this.writer.set(node, NODE_C, this.parseBlock(true));
		} else {
			this.writer.addFlags(node, NF_EXPRESSION_BODY);
			this.writer.set(
				node,
				NODE_C,
				this.parseAssignmentExpression(this.allowReturnType),
			);
		}

		this.inAsync = previousAsync;
		this.inGenerator = previousGenerator;
		this.tokenizer.inAsync = previousAsync;
		this.tokenizer.inGenerator = previousGenerator;
	}

	//-------------------------------------------------------------------------
	// Functions
	//-------------------------------------------------------------------------

	/**
	 * Parses a function expression.
	 * @param start The offset at which the expression begins.
	 * @param isAsync Whether the function was preceded by `async`.
	 * @returns The index of the `FunctionExpression` node.
	 */
	private parseFunctionExpression(start: number, isAsync: boolean): number {
		const node = this.writer.alloc(N_FunctionExpression, start);

		this.next();

		const isGenerator = this.eat(T_STAR);

		if (isAsync) {
			this.writer.addFlags(node, NF_ASYNC);
		}

		if (isGenerator) {
			this.writer.addFlags(node, NF_GENERATOR);
		}

		if (!this.at(T_PAREN_OPEN) && !this.at(T_LT)) {
			this.writer.set(node, NODE_A, this.parseIdentifier());
		}

		this.writer.set(node, NODE_D, this.tryParseTypeParameters());
		this.writer.set(
			node,
			NODE_B,
			this.parseParameterList(isAsync, isGenerator),
		);
		this.writer.set(node, NODE_E, this.tryParseTypeAnnotation());
		this.writer.set(
			node,
			NODE_C,
			this.parseFunctionBody(isAsync, isGenerator),
		);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses a function body, switching the `await` and `yield` contexts.
	 * @param isAsync Whether the function is async.
	 * @param isGenerator Whether the function is a generator.
	 * @param isStatement Whether the function is a declaration, after whose
	 *      closing brace a `/` opens a regular expression rather than divides.
	 * @returns The index of the `BlockStatement` node.
	 */
	protected parseFunctionBody(
		isAsync: boolean,
		isGenerator: boolean,
		isStatement = false,
	): number {
		const previousAsync = this.inAsync;
		const previousGenerator = this.inGenerator;

		this.inAsync = isAsync;
		this.inGenerator = isGenerator;
		this.tokenizer.inAsync = isAsync;
		this.tokenizer.inGenerator = isGenerator;

		const body = this.parseBlock(true, isStatement);

		this.inAsync = previousAsync;
		this.inGenerator = previousGenerator;
		this.tokenizer.inAsync = previousAsync;
		this.tokenizer.inGenerator = previousGenerator;

		return body;
	}

	//-------------------------------------------------------------------------
	// Parameters and Patterns
	//-------------------------------------------------------------------------

	/**
	 * Parses a parenthesized parameter list.
	 * @returns A list handle holding the parameter nodes.
	 */
	parseParameterList(
		isAsync = this.inAsync,
		isGenerator = this.inGenerator,
	): number {
		const previousAsync = this.inAsync;
		const previousGenerator = this.inGenerator;

		/*
		 * A function's parameters are read in the function's own context, not
		 * in the one around it: `FormalParameters[~Yield, ~Await]` for an
		 * ordinary function and `[+Yield]` for a generator. So the `yield` in
		 * `function *g() { function f(x = yield) {} }` is an ordinary name,
		 * belonging to `f`, while the one in `function *g(x = yield) {}` is a
		 * `YieldExpression` that is then not allowed to be there.
		 *
		 * An arrow is the exception and passes nothing, because its
		 * parameters really do inherit — they are read before the `=>` is
		 * known to be coming, and the specification has them as
		 * `ArrowParameters[?Yield, ?Await]`.
		 */
		/*
		 * A default value is an `Initializer[+In]` wherever it is written, so
		 * a parameter list ends a `for` head's ban on the `in` operator the
		 * same way a body does: `for (let f = function (a = b in c) {}; ;);`
		 * is a loop, not a `for`-`in` head.
		 */
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.inAsync = isAsync;
		this.inGenerator = isGenerator;
		this.tokenizer.inAsync = isAsync;
		this.tokenizer.inGenerator = isGenerator;

		const mark = this.writer.startList();

		this.expect(T_PAREN_OPEN);

		while (!this.at(T_PAREN_CLOSE) && !this.at(T_EOF)) {
			const parameter = this.parseParameter();
			const isRest =
				this.writer.get(parameter, NODE_KIND) === N_RestElement;

			const commaStart = this.start;

			this.writer.pushList(parameter);

			if (!this.eat(T_COMMA)) {
				break;
			}

			/*
			 * A rest parameter ends the list, so a comma after it separates it
			 * from nothing. This is the one part of the rule that cannot be
			 * left to `validate()`: a rest parameter that is merely not *last*
			 * is plain to see in the tree, but a trailing comma leaves no
			 * trace in one. Only the trailing case is caught here, so
			 * `f(...a, b)` still reports where the rest of the rule does.
			 */
			if (isRest && this.at(T_PAREN_CLOSE)) {
				throw this.error(
					"A rest parameter may not have a trailing comma.",
					commaStart,
				);
			}
		}

		this.expect(T_PAREN_CLOSE);

		this.allowIn = previousAllowIn;
		this.inAsync = previousAsync;
		this.inGenerator = previousGenerator;
		this.tokenizer.inAsync = previousAsync;
		this.tokenizer.inGenerator = previousGenerator;

		return this.writer.endList(mark);
	}

	/**
	 * Parses one parameter, including TypeScript parameter properties.
	 * @returns The index of the parameter node.
	 */
	parseParameter(): number {
		const start = this.start;
		const decorators = this.parseDecorators();
		let modifiers = 0;
		let sawModifier = false;

		for (;;) {
			const kind = this.kind;
			let bit: number;

			if (kind === T_public) {
				bit = ACCESS_PUBLIC << ACCESS_SHIFT;
			} else if (kind === T_private) {
				bit = ACCESS_PRIVATE << ACCESS_SHIFT;
			} else if (kind === T_protected) {
				bit = ACCESS_PROTECTED << ACCESS_SHIFT;
			} else if (kind === T_readonly) {
				bit = NF_READONLY;
			} else if (kind === T_override) {
				bit = NF_OVERRIDE;
			} else {
				break;
			}

			if (!this.nextStartsBindingElement()) {
				break;
			}

			modifiers |= bit;
			sawModifier = true;
			this.next();
		}

		const element = this.parseBindingElement();

		if (!sawModifier) {
			/*
			 * A decorator alone does not make a parameter property. It belongs
			 * to the binding form itself, whatever that turned out to be, and
			 * does not widen it: the decorator sits outside the binding's own
			 * range, which is what `@typescript-eslint/parser` reports.
			 */
			if (decorators !== 0) {
				this.writer.set(element, NODE_C, decorators);

				/*
				 * A rest parameter is the one binding form whose range covers
				 * its decorators, because TypeScript makes them children of
				 * the parameter rather than of the `...` element inside it.
				 */
				if (this.writer.get(element, NODE_KIND) === N_RestElement) {
					this.writer.set(element, NODE_START, start);
				}
			}

			return element;
		}

		const node = this.writer.alloc(N_TSParameterProperty, start);

		this.writer.set(node, NODE_A, element);
		this.writer.set(node, NODE_B, decorators);
		this.writer.addFlags(node, modifiers);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Determines whether a binding element follows the current token.
	 * @returns `true` when the next token can start a binding element.
	 */
	private nextStartsBindingElement(): boolean {
		const kind = this.tokenizer.peek();

		return (
			isBindingNameKind(kind) ||
			kind === T_BRACE_OPEN ||
			kind === T_BRACKET_OPEN ||
			kind === T_ELLIPSIS ||
			kind === T_this ||
			kind === T_public ||
			kind === T_private ||
			kind === T_protected ||
			kind === T_readonly ||
			kind === T_override
		);
	}

	/**
	 * Parses a binding element: a target with an optional type annotation and
	 * an optional default value.
	 * @returns The index of the pattern node.
	 */
	protected parseBindingElement(): number {
		const start = this.start;

		if (this.at(T_ELLIPSIS)) {
			const node = this.writer.alloc(N_RestElement, start);

			this.next();
			this.writer.set(node, NODE_A, this.parseBindingAtom());
			this.writer.set(node, NODE_B, this.tryParseTypeAnnotation());

			return this.writer.finish(node, this.lastEnd);
		}

		const target = this.parseBindingAtom();

		/*
		 * The `?` and `!` are part of the binding they mark, so they widen it.
		 * A type annotation would widen it further, but there may not be one:
		 * `function f(y?)` is a parameter whose whole text is `y?`.
		 */
		if (this.eat(T_QUESTION)) {
			this.writer.addFlags(target, NF_OPTIONAL);
			this.writer.finish(target, this.lastEnd);
		}

		if (this.at(T_NOT)) {
			this.next();
			this.writer.addFlags(target, NF_DEFINITE);
			this.writer.finish(target, this.lastEnd);
		}

		const annotation = this.tryParseTypeAnnotation();

		if (annotation !== 0) {
			this.writer.set(target, NODE_B, annotation);
			this.writer.finish(target, this.lastEnd);
		}

		if (!this.at(T_ASSIGN)) {
			return target;
		}

		const node = this.writer.alloc(N_AssignmentPattern, start);

		this.next();
		this.writer.set(node, NODE_A, target);
		this.writer.set(node, NODE_B, this.parseAssignmentExpression());

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses a binding target: an identifier or a destructuring pattern.
	 * @returns The index of the pattern node.
	 */
	parseBindingAtom(): number {
		if (this.at(T_BRACKET_OPEN)) {
			return this.parseArrayPattern();
		}

		if (this.at(T_BRACE_OPEN)) {
			return this.parseObjectPattern();
		}

		if (this.at(T_this)) {
			// A `this` parameter carries only a type annotation.
			const node = this.writer.alloc(N_Identifier, this.start);
			const end = this.end;

			this.writer.set(node, NODE_A, end);

			/*
			 * Legal only as a parameter name, and this is the one gate every
			 * pattern comes through — so the word code is what lets
			 * `validate()` catch `var [this] = x` without reading the text.
			 */
			this.writer.addFlags(
				node,
				KIND_IDWORD_CODES[T_this] << IDWORD_SHIFT,
			);
			this.next();

			return this.writer.finish(node, end);
		}

		return this.parseIdentifier();
	}

	/**
	 * Parses an array destructuring pattern.
	 * @returns The index of the `ArrayPattern` node.
	 */
	private parseArrayPattern(): number {
		const node = this.writer.alloc(N_ArrayPattern, this.start);
		const mark = this.writer.startList();
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.next();

		while (!this.at(T_BRACKET_CLOSE) && !this.at(T_EOF)) {
			if (this.at(T_COMMA)) {
				this.writer.pushList(0);
				this.next();
				continue;
			}

			const isRest = this.at(T_ELLIPSIS);

			this.writer.pushList(this.parseBindingElement());

			if (!this.eat(T_COMMA)) {
				break;
			}

			if (isRest) {
				this.writer.addFlags(node, NF_COMMA_AFTER_REST);
			}
		}

		this.expect(T_BRACKET_CLOSE);
		this.allowIn = previousAllowIn;
		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses an object destructuring pattern.
	 * @returns The index of the `ObjectPattern` node.
	 */
	private parseObjectPattern(): number {
		const node = this.writer.alloc(N_ObjectPattern, this.start);
		const mark = this.writer.startList();
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.enterBrace(false);

		while (!this.at(T_BRACE_CLOSE) && !this.at(T_EOF)) {
			if (this.at(T_ELLIPSIS)) {
				const rest = this.writer.alloc(N_RestElement, this.start);

				this.next();
				this.writer.set(rest, NODE_A, this.parseBindingAtom());
				this.writer.pushList(this.writer.finish(rest, this.lastEnd));

				if (!this.eat(T_COMMA)) {
					break;
				}

				this.writer.addFlags(node, NF_COMMA_AFTER_REST);
				continue;
			}

			const start = this.start;
			const property = this.writer.alloc(N_Property, start);
			const computed = this.at(T_BRACKET_OPEN);

			// See `parseObjectProperty`: shorthand makes the key a binding.
			const keyStart = this.start;
			const keyEnd = this.end;
			const keyEscaped = (this.tokenizer.flags & TF_HAS_ESCAPE) !== 0;
			const key = this.parsePropertyName();

			if (computed) {
				this.writer.addFlags(property, NF_COMPUTED);
			}

			this.writer.set(property, NODE_A, key);

			if (this.eat(T_COLON)) {
				this.writer.set(property, NODE_B, this.parseBindingElement());
			} else {
				this.writer.addFlags(property, NF_SHORTHAND);

				if (keyEscaped) {
					this.checkEscapedWord(keyStart, keyEnd);
				}

				if (this.at(T_ASSIGN)) {
					const pattern = this.writer.alloc(
						N_AssignmentPattern,
						start,
					);

					this.next();
					this.writer.set(pattern, NODE_A, key);
					this.writer.set(
						pattern,
						NODE_B,
						this.parseAssignmentExpression(),
					);
					this.writer.set(
						property,
						NODE_B,
						this.writer.finish(pattern, this.lastEnd),
					);
				} else {
					this.writer.set(property, NODE_B, key);
				}
			}

			this.writer.pushList(this.writer.finish(property, this.lastEnd));

			if (!this.eat(T_COMMA)) {
				break;
			}
		}

		this.expect(T_BRACE_CLOSE);
		this.allowIn = previousAllowIn;
		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Reinterprets an already-parsed expression as a binding pattern, which is
	 * what makes `[a, b] = c` produce an `ArrayPattern`.
	 * @param node The node to convert in place.
	 * @returns Nothing.
	 */
	protected toPattern(node: number): void {
		if (node === 0) {
			return;
		}

		const kind = this.writer.get(node, NODE_KIND);

		switch (kind) {
			case N_ArrayExpression: {
				this.retypeAsPattern(node, N_ArrayPattern);
				this.forEachListItem(this.writer.get(node, NODE_A), item => {
					this.toPattern(item);
				});
				return;
			}

			case N_ObjectExpression: {
				this.retypeAsPattern(node, N_ObjectPattern);
				this.forEachListItem(this.writer.get(node, NODE_A), item => {
					this.toPattern(item);
				});
				return;
			}

			case N_Property:
				this.toPattern(this.writer.get(node, NODE_B));
				return;

			case N_SpreadElement:
				this.retypeAsPattern(node, N_RestElement);
				this.toPattern(this.writer.get(node, NODE_A));
				return;

			case N_AssignmentExpression:
				this.retypeAsPattern(node, N_AssignmentPattern);
				this.toPattern(this.writer.get(node, NODE_A));
				return;

			default:
				return;
		}
	}

	/**
	 * Retypes an expression node as the binding pattern that mirrors it.
	 *
	 * Slot C means different things on the two sides. Every binding form uses
	 * it for the decorators a parameter was written with, while
	 * `AssignmentExpression` uses it for the operator's token kind — so
	 * retyping one without clearing it would leave a small integer sitting
	 * where a list handle is expected, and the decoder would follow it into
	 * whatever that part of the list region happens to hold.
	 * @param node The node to convert in place.
	 * @param kind The pattern kind to give it.
	 * @returns Nothing.
	 */
	private retypeAsPattern(node: number, kind: number): void {
		this.writer.retype(node, kind);
		this.writer.set(node, NODE_C, 0);
	}

	/**
	 * Visits every element of a list.
	 * @param handle The list handle.
	 * @param visit The callback to run for each non-empty element.
	 * @returns Nothing.
	 */
	private forEachListItem(
		handle: number,
		visit: (item: number) => void,
	): void {
		if (handle === 0) {
			return;
		}

		const words = this.writer.lists.words;
		const size = words[handle];

		for (let i = 0; i < size; i++) {
			const item = words[handle + 1 + i];

			if (item !== 0) {
				visit(item);
			}
		}
	}

	//-------------------------------------------------------------------------
	// Classes
	//-------------------------------------------------------------------------

	/**
	 * Parses decorators that precede a declaration or member.
	 * @returns A list handle holding the `Decorator` nodes.
	 */
	protected parseDecorators(): number {
		if (!this.at(T_AT)) {
			return 0;
		}

		const mark = this.writer.startList();

		while (this.at(T_AT)) {
			const node = this.writer.alloc(N_Decorator, this.start);

			this.next();
			this.writer.set(
				node,
				NODE_A,
				this.parseCallOrMemberExpression(false, 0, true),
			);
			this.writer.pushList(this.writer.finish(node, this.lastEnd));
		}

		return this.writer.endList(mark);
	}

	/**
	 * Parses a class declaration or expression.
	 * @param nodeKind Either `N_ClassDeclaration` or `N_ClassExpression`.
	 * @param decorators A list handle of decorators parsed before the class.
	 * @returns The index of the class node.
	 */
	protected parseClass(
		nodeKind: number,
		decorators: number,
		start = this.start,
	): number {
		const node = this.writer.alloc(nodeKind, start);

		this.writer.set(node, NODE_G, decorators);

		/*
		 * Every caller reaches here having established that a class begins,
		 * but reading the keyword rather than stepping over it is what keeps
		 * that true. A caller that was wrong once built a class out of
		 * whatever stood here and dropped the word that said otherwise, so
		 * `@dec interface I {}` came back as `class I {}`.
		 */
		this.expect(T_class);

		if (this.atBindingName() && !this.at(T_implements)) {
			this.writer.set(node, NODE_A, this.parseIdentifier());
		}

		this.writer.set(node, NODE_D, this.tryParseTypeParameters());

		if (this.eat(T_extends)) {
			/*
			 * The heritage clause is a `LeftHandSideExpression`, so it may be a
			 * call: `class C extends Mix(A, B) {}` is how a mixin is written.
			 * The type arguments that may follow are the class's own, as in
			 * `class C extends B<T> {}`, and are parsed separately below.
			 */
			const heritage = this.parseCallOrMemberExpression(false);

			/*
			 * `ClassHeritage : extends LeftHandSideExpression`, and an arrow
			 * is an `AssignmentExpression`. Only the async form gets this
			 * far: `class C extends x => x {}` stops at the `=>` on its own,
			 * because `x` is the whole of the heritage and nothing may follow
			 * it, while `async (...)` reads as a call and the arrow is
			 * decided after. Parentheses make it an expression again.
			 */
			if (
				this.writer.get(heritage, NODE_KIND) ===
					N_ArrowFunctionExpression &&
				(this.writer.get(heritage, NODE_FLAGS) & NF_PARENTHESIZED) === 0
			) {
				throw this.error(
					"A class may not extend an arrow function.",
					this.writer.get(heritage, NODE_START),
				);
			}

			this.writer.set(node, NODE_B, heritage);

			if (this.at(T_LT)) {
				this.writer.set(node, NODE_E, this.parseTypeArguments());
			}
		}

		if (this.at(T_implements)) {
			this.next();

			const mark = this.writer.startList();

			do {
				const heritage = this.writer.alloc(
					N_TSClassImplements,
					this.start,
				);

				this.writer.set(
					heritage,
					NODE_A,
					this.parseHeritageExpression(),
				);

				if (this.at(T_LT)) {
					this.writer.set(
						heritage,
						NODE_B,
						this.parseTypeArguments(),
					);
				}

				this.writer.pushList(
					this.writer.finish(heritage, this.lastEnd),
				);
			} while (this.eat(T_COMMA));

			this.writer.set(node, NODE_F, this.writer.endList(mark));
		}

		this.writer.set(
			node,
			NODE_C,
			this.parseClassBody(nodeKind === N_ClassDeclaration),
		);

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses the name in an `extends` or `implements` clause, which is modeled
	 * as an expression rather than as a type name.
	 * @returns The index of the expression node.
	 */
	protected parseHeritageExpression(): number {
		const start = this.start;
		let expression = this.parseIdentifier();

		while (this.eat(T_DOT)) {
			expression = this.finishMember(
				start,
				expression,
				this.parseIdentifierName(),
				false,
				false,
			);
		}

		return expression;
	}

	/**
	 * Parses the body of a class.
	 *
	 * The closing brace decides whether a `/` after the class starts a regular
	 * expression or divides, and the answer differs by form: a declaration is
	 * a statement, so `class C {} /re/.test(s)` is a second statement, while
	 * an expression can be divided. The scanner reads that off the brace
	 * context, so the form has to be handed down here.
	 * @param isStatement `true` when the class is a declaration.
	 * @returns The index of the `ClassBody` node.
	 */
	private parseClassBody(isStatement: boolean): number {
		const node = this.writer.alloc(N_ClassBody, this.start);
		const mark = this.writer.startList();
		const previousSuperProperty = this.allowSuperProperty;

		/*
		 * Nothing inside a class body is parameterized by `[In]` — a field's
		 * `Initializer[+In]` least of all — so a `for` head's ban on the `in`
		 * operator ends at the brace, exactly as it does for a function body.
		 */
		const previousAllowIn = this.allowIn;

		this.allowIn = true;
		this.allowSuperProperty = true;
		this.enterBrace(isStatement);

		while (!this.at(T_BRACE_CLOSE) && !this.at(T_EOF)) {
			if (this.eat(T_SEMICOLON)) {
				continue;
			}

			this.writer.pushList(this.parseClassMember());
		}

		this.expect(T_BRACE_CLOSE);
		this.allowIn = previousAllowIn;
		this.allowSuperProperty = previousSuperProperty;
		this.writer.set(node, NODE_A, this.writer.endList(mark));

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Parses one class member, including all of its modifiers.
	 * @returns The index of the member node.
	 */
	private parseClassMember(): number {
		const start = this.start;
		const decorators = this.parseDecorators();
		let flags = 0;
		let isStatic = false;
		let isAbstract = false;
		let isAsync = false;
		let isGenerator = false;
		let isAccessor = false;
		let methodKind = MKIND_INIT;

		for (;;) {
			const kind = this.kind;

			/*
			 * `static` is the one modifier a line break may follow, so
			 * `class C { static\n x = 1; }` declares a static `x` rather than a
			 * field named `static`. Every other modifier, `accessor` and the
			 * TypeScript-only ones alike, is written on the name's own line.
			 */
			if (kind === T_static && this.nextStartsClassElementName(true)) {
				this.next();
				isStatic = true;
				continue;
			}

			if (kind === T_abstract && this.nextStartsClassElementName()) {
				this.next();
				isAbstract = true;
				continue;
			}

			if (kind === T_declare && this.nextStartsClassElementName()) {
				this.next();
				flags |= NF_DECLARE;
				continue;
			}

			if (kind === T_override && this.nextStartsClassElementName()) {
				this.next();
				flags |= NF_OVERRIDE;
				continue;
			}

			if (kind === T_readonly && this.nextStartsClassElementName()) {
				this.next();
				flags |= NF_READONLY;
				continue;
			}

			if (
				(kind === T_public ||
					kind === T_private ||
					kind === T_protected) &&
				this.nextStartsClassElementName()
			) {
				const access =
					kind === T_public
						? ACCESS_PUBLIC
						: kind === T_private
							? ACCESS_PRIVATE
							: ACCESS_PROTECTED;

				/*
				 * One node holds one accessibility, in two bits, so a second
				 * modifier has nowhere to go: `public private x` would pack
				 * to the value `protected` and read back as a member the
				 * program never wrote. There is no tree for this, which is
				 * what puts it here rather than in `validate()`.
				 */
				if ((flags & ACCESS_MASK) !== 0) {
					throw this.error(
						"An accessibility modifier may only be written once.",
						this.start,
					);
				}

				this.next();
				flags |= access << ACCESS_SHIFT;
				continue;
			}

			if (kind === T_accessor && this.nextStartsClassElementName()) {
				this.next();
				isAccessor = true;
				continue;
			}

			break;
		}

		// An index signature stands in for a named member.
		if (this.atIndexSignature()) {
			const signature = this.parseIndexSignature(
				start,
				(flags & NF_READONLY) !== 0,
			);

			this.writer.addFlags(signature, flags & ~NF_READONLY);

			if (isStatic) {
				this.writer.addFlags(signature, NF_STATIC);
			}

			this.semicolon();

			return this.writer.finish(signature, this.lastEnd);
		}

		// A static initialization block has no name.
		if (isStatic && this.at(T_BRACE_OPEN)) {
			const node = this.writer.alloc(N_StaticBlock, start);
			const mark = this.writer.startList();

			this.enterBrace(true);

			while (!this.at(T_BRACE_CLOSE) && !this.at(T_EOF)) {
				this.writer.pushList(this.parseStatement());
			}

			this.expect(T_BRACE_CLOSE);
			this.writer.set(node, NODE_A, this.writer.endList(mark));

			return this.writer.finish(node, this.lastEnd);
		}

		if (this.at(T_async) && this.nextStartsClassElementName()) {
			this.next();
			isAsync = true;
		}

		if (this.eat(T_STAR)) {
			isGenerator = true;
		}

		/*
		 * `get` and `set` carry no `[no LineTerminator here]`, unlike `async`
		 * and `accessor`, so a name on the next line is still the accessor's
		 * name: `get \n x() {}` is a getter rather than a field called `get`.
		 * An automatic semicolon would only be inserted if nothing else could
		 * be parsed, and the accessor parses.
		 */
		if (
			!isAsync &&
			!isGenerator &&
			(this.at(T_get) || this.at(T_set)) &&
			this.nextStartsClassElementName(true, false)
		) {
			methodKind = this.at(T_get) ? MKIND_GET : MKIND_SET;
			this.next();
		}

		const computed = this.at(T_BRACKET_OPEN);
		const key = this.parsePropertyName();
		const optional = this.eat(T_QUESTION);
		const definite = !optional && this.at(T_NOT);

		if (definite) {
			this.next();
		}

		if (
			methodKind !== MKIND_INIT ||
			isAsync ||
			isGenerator ||
			this.at(T_PAREN_OPEN) ||
			this.at(T_LT)
		) {
			/*
			 * `accessor` makes a field into a getter and setter pair, so
			 * there is no accessor method for it to make and no node kind to
			 * record it on. Like a repeated accessibility modifier, it would
			 * otherwise be dropped and read back as a plain method.
			 */
			if (isAccessor) {
				throw this.error(
					"An 'accessor' modifier may only appear on a class field.",
					this.writer.get(key, NODE_START),
				);
			}

			return this.finishMethodDefinition(
				start,
				key,
				decorators,
				flags,
				isStatic,
				isAbstract,
				computed,
				optional,
				methodKind === MKIND_INIT ? MKIND_METHOD : methodKind,
				isAsync,
				isGenerator,
			);
		}

		return this.finishPropertyDefinition(
			start,
			key,
			decorators,
			flags,
			isStatic,
			isAbstract,
			isAccessor,
			computed,
			optional,
			definite,
		);
	}

	/**
	 * Builds a method definition node from already-parsed modifiers.
	 * @param start The offset at which the member began.
	 * @param key The member's key node.
	 * @param decorators A list handle of the member's decorators.
	 * @param flags Modifier flags gathered so far.
	 * @param isStatic Whether the member is static.
	 * @param isAbstract Whether the member is abstract.
	 * @param computed Whether the key was computed.
	 * @param optional Whether the member was marked with `?`.
	 * @param methodKind The packed method kind.
	 * @param isAsync Whether the method is async.
	 * @param isGenerator Whether the method is a generator.
	 * @returns The index of the method node.
	 */
	private finishMethodDefinition(
		start: number,
		key: number,
		decorators: number,
		flags: number,
		isStatic: boolean,
		isAbstract: boolean,
		computed: boolean,
		optional: boolean,
		methodKind: number,
		isAsync: boolean,
		isGenerator: boolean,
	): number {
		const node = this.writer.alloc(
			isAbstract ? N_TSAbstractMethodDefinition : N_MethodDefinition,
			start,
		);
		const isConstructor =
			!computed &&
			!isStatic &&
			methodKind === MKIND_METHOD &&
			this.isNamed(key, "constructor");

		this.writer.set(node, NODE_A, key);
		this.writer.set(node, NODE_C, decorators);
		this.writer.addFlags(node, flags);

		if (isStatic) {
			this.writer.addFlags(node, NF_STATIC);
		}

		if (computed) {
			this.writer.addFlags(node, NF_COMPUTED);
		}

		if (optional) {
			this.writer.addFlags(node, NF_OPTIONAL);
		}

		this.writer.addFlags(
			node,
			(isConstructor ? MKIND_CONSTRUCTOR : methodKind) << MKIND_SHIFT,
		);

		const previousSuperCall = this.allowSuperCall;

		this.allowSuperCall = isConstructor;
		this.writer.set(
			node,
			NODE_B,
			this.parseMethodValue(isAsync, isGenerator),
		);
		this.allowSuperCall = previousSuperCall;

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Builds a property definition node from already-parsed modifiers.
	 * @param start The offset at which the member began.
	 * @param key The member's key node.
	 * @param decorators A list handle of the member's decorators.
	 * @param flags Modifier flags gathered so far.
	 * @param isStatic Whether the member is static.
	 * @param isAbstract Whether the member is abstract.
	 * @param isAccessor Whether the member used the `accessor` keyword.
	 * @param computed Whether the key was computed.
	 * @param optional Whether the member was marked with `?`.
	 * @param definite Whether the member was marked with `!`.
	 * @returns The index of the property node.
	 */
	private finishPropertyDefinition(
		start: number,
		key: number,
		decorators: number,
		flags: number,
		isStatic: boolean,
		isAbstract: boolean,
		isAccessor: boolean,
		computed: boolean,
		optional: boolean,
		definite: boolean,
	): number {
		let nodeKind = N_PropertyDefinition;

		if (isAccessor) {
			nodeKind = isAbstract
				? N_TSAbstractAccessorProperty
				: N_AccessorProperty;
		} else if (isAbstract) {
			nodeKind = N_TSAbstractPropertyDefinition;
		}

		const node = this.writer.alloc(nodeKind, start);

		this.writer.set(node, NODE_A, key);
		this.writer.set(node, NODE_C, decorators);
		this.writer.set(node, NODE_D, this.tryParseTypeAnnotation());
		this.writer.addFlags(node, flags);

		if (isStatic) {
			this.writer.addFlags(node, NF_STATIC);
		}

		if (computed) {
			this.writer.addFlags(node, NF_COMPUTED);
		}

		if (optional) {
			this.writer.addFlags(node, NF_OPTIONAL);
		}

		if (definite) {
			this.writer.addFlags(node, NF_DEFINITE);
		}

		if (this.eat(T_ASSIGN)) {
			this.writer.set(node, NODE_B, this.parseAssignmentExpression());
		}

		this.semicolon();

		return this.writer.finish(node, this.lastEnd);
	}

	/**
	 * Determines whether a key node names something, however it spells it.
	 *
	 * A class element's name is its string value, so `"constructor"() {}`
	 * declares the constructor exactly as `constructor() {}` does.
	 * @param key The key node to test.
	 * @param name The name to compare against.
	 * @returns `true` when the key spells exactly that name.
	 */
	private isNamed(key: number, name: string): boolean {
		const kind = this.writer.get(key, NODE_KIND);

		if (kind === N_Literal) {
			if (this.writer.get(key, NODE_A) !== LIT_STRING) {
				return false;
			}

			const raw = this.source.slice(
				this.writer.get(key, NODE_START) + 1,
				this.writer.get(key, NODE_END) - 1,
			);

			return (
				(raw.indexOf("\\") === -1 ? raw : decodeEscapes(raw, false)) ===
				name
			);
		}

		if (kind !== N_Identifier) {
			return false;
		}

		const start = this.writer.get(key, NODE_START);
		const end = this.writer.get(key, NODE_END);

		if (end - start !== name.length) {
			return false;
		}

		for (let i = 0; i < name.length; i++) {
			if (this.source.charCodeAt(start + i) !== name.charCodeAt(i)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Determines whether a class element name follows the current token.
	 * @param allowNewline Whether a line break between the two is allowed. It
	 *      is after `static`, `get`, and `set`, and not after `async`,
	 *      `accessor`, or any of TypeScript's modifiers — each of which ends
	 *      the member and leaves a field named after itself.
	 * @param allowGenerator Whether a `*` counts as the start of what follows.
	 *      It does after `static` and `async`, and never after `get` or `set`:
	 *      no accessor is a generator, so `get \n *a() {}` is a field named
	 *      `get` and a generator method beside it.
	 * @returns `true` when the next token can start a class element name.
	 */
	private nextStartsClassElementName(
		allowNewline = false,
		allowGenerator = true,
	): boolean {
		const kind = this.tokenizer.peek();

		return (
			(isIdentifierNameKind(kind) ||
				kind === T_STRING ||
				kind === T_NUMBER ||
				kind === T_BRACKET_OPEN ||
				kind === T_PRIVATE_IDENT ||
				(kind === T_STAR && allowGenerator) ||
				kind === T_BRACE_OPEN) &&
			(allowNewline || !this.tokenizer.peekNewlineBefore)
		);
	}

	//-------------------------------------------------------------------------
	// Layer Boundaries
	//-------------------------------------------------------------------------

	/**
	 * Parses a JSX element or fragment starting at the current `<`.
	 * @param after What surrounds the element, which decides how the token
	 *      after it is scanned.
	 * @returns The index of the element node.
	 */
	protected abstract parseJsxRoot(after: number): number;

	/**
	 * Parses a statement.
	 * @returns The index of the statement node.
	 */
	abstract parseStatement(): number;

	/**
	 * Parses a brace-delimited block of statements.
	 * @param withDirectives Whether a directive prologue may appear here.
	 * @returns The index of the `BlockStatement` node.
	 */
	abstract parseBlock(
		withDirectives?: boolean,
		isStatement?: boolean,
	): number;
}
