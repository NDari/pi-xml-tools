import assert from "node:assert/strict";
import { test } from "node:test";
import { foldHistory, prependToFirstUser, renderToolInstructions, rewriteMessages } from "../src/prompt.ts";

test("tool list uses headings, not <tool> tags, and warns against code fences", () => {
	const text = renderToolInstructions([
		{
			name: "read",
			description: "Read a file.",
			parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
		} as any,
	]);
	assert.ok(text.includes("### read\nRead a file."));
	assert.ok(!text.includes("<tool name="), "models copied <tool name> into their calls");
	assert.ok(text.includes("Never wrap it in a code fence (```)."));
	assert.ok(text.includes('<tool_call name="read">\n<parameter name="path">src/index.ts</parameter>\n</tool_call>'));
});

test("instructions open by saying the tools are connected", () => {
	// Models given tools as text next to native function declarations (added
	// by some gateways) assumed the text tools were not connected.
	const text = renderToolInstructions([
		{ name: "read", description: "Read a file.", parameters: { type: "object", properties: {} } } as any,
	]);
	const [opening] = text.split("\n\nTo call a tool, write a tool call block");
	assert.equal(
		opening,
		"# Tool use\n\nYou can call tools to act on the user's machine. These tools are connected: " +
			"every tool call you write in the format below is run on the user's machine and its result is sent back to you. " +
			"They are described here as text instead of as function declarations, but they work the same way. " +
			"If other tools or functions are also offered to you, do not use them for reading or writing files, " +
			"running commands or searching the user's project; use the tools listed below.",
	);
});

test("instructions are prepended to the first user message only", () => {
	const messages: any[] = [
		{ role: "user", content: "Read README.md", timestamp: 1 },
		{ role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 },
		{ role: "user", content: [{ type: "text", text: "thanks" }], timestamp: 3 },
	];
	const out = prependToFirstUser(messages, "SYSTEM PROMPT\n# Tool use");
	assert.deepEqual(out[0].content, [{ type: "text", text: "<instructions>\nSYSTEM PROMPT\n# Tool use\n</instructions>\n\nRead README.md" }]);
	assert.equal(out[2], messages[2], "later user messages are untouched");
	assert.equal(messages[0].content, "Read README.md", "input is not mutated");
	// Images stay after the instructions and the user's text.
	const img = { type: "image", data: "x", mimeType: "image/png" };
	const withImage = prependToFirstUser([{ role: "user", content: [{ type: "text", text: "look" }, img], timestamp: 1 } as any], "P");
	assert.deepEqual(withImage[0].content, [{ type: "text", text: "<instructions>\nP\n</instructions>\n\nlook" }, img]);
	// Nothing to add, or no user message yet.
	assert.equal(prependToFirstUser(messages, undefined), messages);
	assert.equal(prependToFirstUser([], "P")[0].role, "user");
});

test("history is folded into the last user message as a transcript", () => {
	const img = { type: "image", data: "x", mimeType: "image/png" };
	const messages: any[] = [
		{ role: "user", content: [{ type: "text", text: "look" }, img], timestamp: 1 },
		{ role: "assistant", content: [{ type: "text", text: "a cat" }], timestamp: 2 },
		{ role: "user", content: [{ type: "text", text: "and" }, { type: "text", text: "now?" }], timestamp: 3 },
	];
	const out = foldHistory(messages);
	assert.equal(out.length, 1);
	assert.equal(out[0].role, "user");
	assert.equal(out[0].timestamp, 3);
	assert.deepEqual(out[0].content, [
		{ type: "text", text: "<conversation>\nThe conversation so far, oldest first. Answer the message after it.\n\n<user>\nlook" },
		img,
		{
			type: "text",
			text: "\n</user>\n\n<assistant>\na cat\n</assistant>\n</conversation>\n\nand\n\nnow?",
		},
	]);
	assert.equal(messages.length, 3, "input is not mutated");
	assert.equal(messages[2].content.length, 2, "input is not mutated");
	// Nothing to fold: a single user message, or none.
	const single: any[] = [{ role: "user", content: "hi", timestamp: 1 }];
	assert.equal(foldHistory(single), single);
	assert.deepEqual(foldHistory([]), []);
});

test("folded history carries tool calls and results, and takes the instructions first", () => {
	const messages: any[] = [
		{ role: "user", content: "Read a.txt", timestamp: 1 },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "secret" },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.txt" } },
			],
			timestamp: 2,
		},
		{ role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "A" }], isError: false, timestamp: 3 },
	];
	const out = prependToFirstUser(foldHistory(rewriteMessages(messages, { supportsImages: false })), "P");
	assert.equal(out.length, 1);
	const text = (out[0].content as any[])[0].text as string;
	assert.ok(text.startsWith("<instructions>\nP\n</instructions>\n\n<conversation>\n"), text);
	assert.ok(text.includes("<user>\nRead a.txt\n</user>"), text);
	assert.ok(text.includes('<assistant>\n<tool_call name="read">'), text);
	assert.ok(text.endsWith('</conversation>\n\n<tool_result name="read" status="ok">\nA\n</tool_result>'), text);
	assert.ok(!text.includes("secret"), "thinking is left out");
});
