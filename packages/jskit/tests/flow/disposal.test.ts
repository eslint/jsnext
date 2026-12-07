/**
 * @fileoverview Tests for the suspensions that are not written as an `await`
 * expression: the disposal an `await using` declaration awaits as its scope
 * ends, and the step a `for await` loop awaits on every trip through its
 * head.
 */

import { describe, expect, it } from "vitest";
import { blockById, edgesOf, graphOf, handleOf } from "./helpers.js";

describe("await using", () => {
	it("suspends at the end of the scope, not at the declaration", () => {
		const { tree } = graphOf(
			"async function f() { await using a = open(); const x = 1; }\nafter();",
		);
		const graph = tree.graphs[1];
		const resumes = edgesOf(graph).filter(edge => edge.kind === "resume");

		expect(resumes).toHaveLength(1);
		expect(resumes[0].condition?.type).toBe("VariableDeclaration");

		// What follows the declaration runs before the disposal is awaited.
		const body = graph.blocks.find(block =>
			block.writes.some(write => write.symbol === "x"),
		)!;

		expect(body.successors.map(edge => edge.to)).toContain(resumes[0].from);

		// The function returns from what the disposal resumes into.
		expect(graph.returned).toHaveLength(1);
		expect(
			blockById(graph, resumes[0].to).successors.map(edge => edge.to),
		).toContain(graph.returned[0]);
	});

	it("leaves what comes before the declaration outside the region", () => {
		const { tree } = graphOf(
			"async function f() { if (q) { return 1; } await using a = open(); }",
		);
		const graph = tree.graphs[1];
		const returning = graph.blocks.find(block => block.returns)!;

		// Nothing has been acquired yet, so this return awaits nothing.
		expect(returning.successors).toEqual([]);
		expect(graph.returned).toContain(returning.blockId);
	});

	it("routes a return through the disposal", () => {
		const { tree } = graphOf(
			"async function f() { await using a = open(); return a; }",
		);
		const graph = tree.graphs[1];
		const returning = graph.blocks.find(block => block.returns)!;
		const abrupt = returning.successors.find(
			edge => edge.kind === "abrupt",
		)!;
		const resume = edgesOf(graph).find(edge => edge.kind === "resume")!;

		expect(abrupt.to).toBe(resume.from);
		expect(graph.returned).toEqual([resume.to]);

		// Every path returns, so nothing runs off the end of the body.
		expect(blockById(graph, graph.implicit!).reachable).toBe(false);
	});

	it("routes a throw through the disposal and out of the function", () => {
		const { tree } = graphOf(
			"async function f() { await using a = open(); throw new Error(); }",
		);
		const graph = tree.graphs[1];
		const resume = edgesOf(graph).find(edge => edge.kind === "resume")!;
		const throwing = graph.blocks.find(block => block.throws)!;

		expect(
			throwing.successors.find(edge => edge.kind === "exception")?.to,
		).toBe(resume.from);
		expect(graph.thrown).toEqual([resume.to]);
	});

	it("routes a break through the disposal to its target", () => {
		const fixture = graphOf(
			"async function f() { for (;;) { await using a = open(); break; }\nafter(); }",
		);
		const graph = fixture.tree.graphs[1];
		const resume = edgesOf(graph).find(edge => edge.kind === "resume")!;

		expect(
			fixture.reader.isReachable(
				handleOf(fixture, "ExpressionStatement", 0),
			),
		).toBe(true);
		expect(
			blockById(graph, resume.to).successors.map(edge => edge.to),
		).toContain(
			fixture.reader.blockOfNode(
				handleOf(fixture, "ExpressionStatement", 0),
			),
		);
	});

	it("disposes in reverse, one suspension for each declaration", () => {
		const { tree } = graphOf(
			"async function f() { await using a = open(); await using b = open(); }",
		);
		const graph = tree.graphs[1];
		const resumes = edgesOf(graph).filter(edge => edge.kind === "resume");

		expect(resumes).toHaveLength(2);

		const first = resumes.find(edge => edge.condition?.start === 21)!;
		const second = resumes.find(edge => edge.condition?.start !== 21)!;

		// `b` is disposed of first, and resumes into the disposal of `a`.
		expect(
			blockById(graph, second.to).successors.map(edge => edge.to),
		).toContain(first.from);
	});

	it("suspends at the top level of a module", () => {
		const { tree } = graphOf("await using a = open();\nafter();");
		const graph = tree.graphs[0];
		const resumes = edgesOf(graph).filter(edge => edge.kind === "resume");

		expect(resumes).toHaveLength(1);
		expect(graph.returned).toHaveLength(1);
	});

	it("disposes of a for-of head binding as each iteration ends", () => {
		const { tree } = graphOf(
			"async function f() { for (await using a of items) { use(a); } }",
		);
		const graph = tree.graphs[1];
		const resume = edgesOf(graph).find(edge => edge.kind === "resume")!;
		const back = edgesOf(graph).find(edge => edge.back)!;

		// The disposal sits between the body and the trip back to the head.
		expect(back.from).toBe(
			blockById(graph, resume.to).successors.find(
				edge => edge.kind === "normal",
			)!.to,
		);
	});

	it("disposes of a for head binding once, as the loop is left", () => {
		const { tree } = graphOf(
			"async function f() { for (await using a = open(); test();) { use(a); }\nafter(); }",
		);
		const graph = tree.graphs[1];
		const resumes = edgesOf(graph).filter(edge => edge.kind === "resume");
		const back = edgesOf(graph).find(edge => edge.back)!;

		expect(resumes).toHaveLength(1);

		// The back edge stays inside the region; only the exit leaves it.
		expect(back.to).not.toBe(resumes[0].from);
	});

	it("adds no suspension for a plain using", () => {
		const { tree } = graphOf("function f() { using a = open(); use(a); }");

		expect(
			edgesOf(tree.graphs[1]).filter(edge => edge.kind === "resume"),
		).toEqual([]);
	});
});

describe("for await", () => {
	it("suspends in the head before choosing to iterate or finish", () => {
		const { tree } = graphOf(
			"async function f() { for await (const x of items) { use(x); } }",
		);
		const graph = tree.graphs[1];
		const resume = edgesOf(graph).find(edge => edge.kind === "resume")!;
		const step = blockById(graph, resume.to);

		expect(resume.condition?.type).toBe("ForOfStatement");
		expect(blockById(graph, resume.from).loopHead).toBe(true);
		expect(step.successors.map(edge => edge.kind).sort()).toEqual([
			"done",
			"iterate",
		]);
	});

	it("adds no suspension to an ordinary for-of", () => {
		const { tree } = graphOf("for (const x of items) { use(x); }");

		expect(
			edgesOf(tree.graphs[0]).filter(edge => edge.kind === "resume"),
		).toEqual([]);
	});
});
