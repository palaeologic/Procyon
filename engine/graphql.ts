/** Answers GraphQL about one scope: reads a question, counts what it could cost, and then runs it. */
import {
  execute, getOperationAST, GraphQLError, introspectionTypes, isInterfaceType, isObjectType, parse, validate,
  type DocumentNode, type ExecutionResult, type GraphQLNamedType, type OperationDefinitionNode, type SelectionSetNode, type ValueNode,
} from "graphql";
import { LIMITS, type Reason } from "../contract/explorer.ts";
import type { Example } from "../contract/session.ts";
import { examples } from "./examples.ts";
import { makeSchema, MOST_TEXT, Use } from "./graphql-schema.ts";
import type { Engine } from "./index.ts";
import { Cursors } from "./request.ts";
import { Run, Stopped } from "./run.ts";

/** Values that one question may bring back, and words it may be written with. */
const MOST = { values: 100_000, words: 10_000 };
/** Longer names count as several values, because each of them is repeated on every record. */
const NAME = 32;

export interface GraphqlRequest { query: string; variables?: Record<string, unknown> | null; operationName?: string | null }

const SAID: Partial<Record<Reason, string>> = {
  timeout: "This question took too long and was stopped. Ask for less at a time.",
  budget: "There is too much to look through for this question. Ask for less at a time, or narrow it down with `where` or `search`.",
  bytes: `The answer is larger than ${MOST_TEXT / 1024 / 1024} MB. Ask for fewer records or fields at a time.`,
  expired: "`after` doesn't work any more. It fits the same question on the same data, for 10 minutes. Start again without it.",
  invalid: `A question can have up to ${LIMITS.conditions} conditions, up to ${LIMITS.nesting} levels deep, with texts of up to ${LIMITS.text} characters.`,
  "not-found": "A condition names a record that isn't there.",
  cancelled: "This question was cancelled.",
};

// Questions about the schema itself can multiply too, and are answered by functions of the library. Counting those keeps them within the same limits.
for (const field of introspectionTypes.filter(isObjectType).flatMap(type => Object.values(type.getFields()))) {
  const { resolve } = field;
  field.resolve = (source, args, use, info) => {
    if (use instanceof Use) use.budget.spend(20);
    return resolve!(source, args, use, info);
  };
}

export class GraphqlEngine {
  private made?: ReturnType<typeof makeSchema>;
  private readonly cursors: Cursors;

  constructor(private readonly engine: Engine, secret: string) {
    this.cursors = new Cursors(secret, engine.scope.snapshot);
  }

  /** Made when the first question comes, because most readers never ask one. */
  get schema() {
    return this.made ??= makeSchema(this.engine, this.cursors);
  }

  /** A whole answer, or errors and no data. An unexpected error is thrown, never described in the reply. */
  answer(request: GraphqlRequest, run = new Run()): ExecutionResult {
    try {
      return this.run(request, run);
    } catch (error) {
      if (error instanceof GraphQLError) return { errors: [error] };
      if (error instanceof RangeError) return refuse("This question is nested too deeply.");
      const said = error instanceof Stopped && SAID[error.reason];
      if (said) return refuse(said);
      throw error;
    }
  }

  /** For both languages, because they need the same look at the data. */
  examples(): Example[] {
    return examples(this.engine.scope, this.schema);
  }

  private run({ query, variables, operationName }: GraphqlRequest, run: Run): ExecutionResult {
    const document = parse(query, { maxLexicalTokens: MOST.words });
    if (document.definitions.some(one => one.kind === "OperationDefinition" && one.operation !== "query")) {
      return refuse("Procyon is for reading. Change the data where it lives.");
    }
    const operation = getOperationAST(document, operationName);
    if (!operation) return refuse(operationName ? "No query here has the name in `operationName`." : "Write one query, or say with `operationName` which one to run.");
    const errors = validate(this.schema, document, undefined, { maxErrors: 5 });
    if (errors.at(-1)?.message === "Validation aborted.") return refuse("This question repeats the same fields too often. Write each of them once.");
    if (errors.length) return { errors };
    run.check();
    this.checkCost(document, operation, variables ?? {});

    const result = execute({ schema: this.schema, document, variableValues: variables, operationName, contextValue: new Use(run) }) as ExecutionResult;
    if (result.errors) {
      // An answer with gaps would look whole, so one error is enough to send none of it.
      const causes = result.errors.map(({ originalError }) => originalError);
      throw causes.find(cause => cause instanceof Stopped) ?? causes.find(cause => cause && !(cause instanceof GraphQLError)) ?? result.errors[0];
    }
    return { data: result.data, extensions: { snapshot: this.engine.scope.snapshot } };
  }

  /**
   * Refuses a question that could bring back too much, before it is run. Lists inside lists
   * multiply. A list counts as long as the longest one there is, or as long as asked for.
   */
  private checkCost(document: DocumentNode, operation: OperationDefinitionNode, variables: Record<string, unknown>) {
    const { schema } = this;
    const fragments = new Map(document.definitions.flatMap(one => one.kind === "FragmentDefinition" ? [[one.name.value, one]] : []));
    const known = new Map<string, number>();
    let longest = { name: "", rows: 0 };

    const number = (node: ValueNode | undefined): number => {
      if (node?.kind === "IntValue") return Number(node.value);
      if (node?.kind !== "Variable") return LIMITS.page;
      const given = variables[node.name.value];
      return typeof given === "number" ? given : number(operation.variableDefinitions?.find(({ variable }) => variable.name.value === node.name.value)?.defaultValue);
    };
    /** Values in one object of this type. `page` is the length of the list that the object describes, if it is one. */
    const count = ({ selections }: SelectionSetNode, type: GraphQLNamedType, page: number): number => selections.reduce((sum, node) => {
      if (node.kind === "InlineFragment") return sum + count(node.selectionSet, node.typeCondition ? schema.getType(node.typeCondition.name.value)! : type, page);
      if (node.kind === "FragmentSpread") {
        const { typeCondition, selectionSet } = fragments.get(node.name.value)!, key = `${node.name.value} ${page}`;
        if (!known.has(key)) known.set(key, count(selectionSet, schema.getType(typeCondition.name.value)!, page));
        return sum + known.get(key)!;
      }
      sum += Math.ceil((node.alias ?? node.name).value.length / NAME);
      const field = isObjectType(type) || isInterfaceType(type) ? type.getFields()[node.name.value] : undefined;
      if (!field || !node.selectionSet) return sum;
      const { rows, times = 1 } = field.extensions as { rows?: number; times?: number | "page" };
      if (rows !== undefined) {
        const first = number(node.arguments?.find(one => one.name.value === "first")?.value);
        if (first < 0 || first > LIMITS.maxPage) throw new GraphQLError(`\`first\` can be from 0 to ${LIMITS.maxPage}. Use \`after\` to go on from there.`, { nodes: node });
        page = Math.min(first, rows);
        if (page > longest.rows) longest = { name: node.name.value, rows: page };
      }
      return sum + (times === "page" ? page : times) * count(node.selectionSet, schema.getType(String(field.type).replace(/[[\]!]/g, ""))!, page);
    }, 0);

    const values = count(operation.selectionSet, schema.getQueryType()!, 1);
    if (values <= MOST.values) return;
    throw new GraphQLError(`This question could bring back ${values > 1e12 ? "far too many" : `up to ${values.toLocaleString("en-GB")}`} values, and ${MOST.values.toLocaleString("en-GB")} is the most. ` +
      `Lists inside lists multiply, so ask for fewer records with \`first\`, above all in \`${longest.name}\`.`);
  }
}

const refuse = (message: string): ExecutionResult => ({ errors: [new GraphQLError(message)] });
