// Croche Code's interactive surface. Only pass exact Pi commands through to Pi's dispatcher.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentSession } from "../../core/agent-session.ts";
import { BUILTIN_SLASH_COMMANDS } from "../../core/slash-commands.ts";

export interface CrocheRow {
	id: string;
	name: string;
	used: number;
}

export interface CrocheView {
	id: string;
	banner: string;
	resumeNotice?: string;
	/** What was said before this start. Only drawn, never sent. */
	earlier: AgentMessage[];
	/** Shown after the earlier messages, which can push the header out of the screen. */
	warnings: string[];
	planUsage?: string;
	usage: () => Promise<string | undefined>;
	list: () => Promise<CrocheRow[]>;
	rename: (name: string) => Promise<string>;
	switchSession: (id: string | null) => Promise<void>;
	/** The question whether this folder may instruct the agent. The answer counts from the next start. */
	trust: () => { title: string; options: string[]; answer: (option: string) => boolean };
	dev: boolean;
}

const supported = new Set([
	"new",
	"resume",
	"name",
	"model",
	"thinking",
	"session",
	"settings",
	"usage",
	"copy",
	"trust",
	"hotkeys",
	"quit",
]);

export const crocheCommands = BUILTIN_SLASH_COMMANDS.filter((command) => supported.has(command.name)).map((command) =>
	command.name === "quit"
		? { name: "quit", description: "Quit Croche Code" }
		: command.name === "trust"
			? { name: "trust", description: "Choose whether this folder may instruct the agent" }
			: command,
);

// The rows of /settings whose keys croche/settings.mjs keeps. Any other row would change nothing.
export const crocheSettings = new Set([
	"show-images",
	"image-width-cells",
	"auto-resize-images",
	"block-images",
	"skill-commands",
	"show-hardware-cursor",
	"editor-padding",
	"output-padding",
	"autocomplete-max-visible",
	"clear-on-shrink",
	"terminal-progress",
	"mermaid-rendering",
	"quiet-startup",
	"tui-mode",
	"fullscreen-exit-output",
	"fullscreen-scrollbar",
	"fullscreen-copy-on-select",
	"fullscreen-wheel-scroll-lines",
	"theme",
]);

crocheCommands.push({ name: "usage", description: "Show plan usage and reset time" });

// Pi's own commands, with those it does not list. Pi's dispatcher takes these names before any template, so a template
// of the user cannot have one: it would open a command that we refuse.
export const reservedCommands = new Set([
	...BUILTIN_SLASH_COMMANDS.map((command) => command.name),
	...["usage", "debug", "arminsayshi", "radius", "dementedelves"],
]);

/** Whether this text calls a template of the user or a skill. It is then a message for the agent, not a command. */
export function callsLoaded(text: string, session: Pick<AgentSession, "promptTemplates" | "resourceLoader">): boolean {
	const [command] = text.slice(1).split(/\s/, 1);
	return (
		!reservedCommands.has(command) &&
		(session.promptTemplates.some((template) => template.name === command) ||
			session.resourceLoader.getSkills().skills.some((skill) => `skill:${skill.name}` === command))
	);
}

/** Why this command cannot run, or undefined. */
export function crocheNotice(text: string): string | undefined {
	const [command] = text.slice(1).split(/\s/, 1);
	switch (command) {
		case "compact":
			return "Croche folds older context automatically. No manual summary was run. See /session.";
		case "clone":
		case "fork":
		case "tree":
			return "Branching is unavailable. Use /new for unrelated work and /resume to return.";
		case "login":
		case "logout":
			return `Use /quit, then run croche-code ${command} in your shell. Log out before changing accounts.`;
	}
	if (
		supported.has(command) &&
		(text === `/${command}` ||
			((command === "model" || command === "thinking" || command === "name") && text.startsWith(`/${command} `)))
	)
		return;
	return "Command unavailable in Croche Code. Type / for commands.";
}

export function getLastAnswer(messages: AgentMessage[]): string | undefined {
	return messages
		.map((message) =>
			message.role === "assistant"
				? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
				: "",
		)
		.findLast(Boolean);
}

export function thinkingLabel(level: string, croche?: CrocheView): string {
	return croche && level === "minimal" ? "Provider default" : level;
}

export function crocheCredits(usage: AgentSession["crocheUsage"]): string {
	return (usage?.credits ?? 0).toFixed(2);
}

export function crocheSession(session: AgentSession, view: CrocheView): string {
	const usage = session.crocheUsage;
	return [
		"Croche Code · Built on Pi",
		`Session: ${session.sessionManager.getSessionName() || "Unnamed"} · ${view.id}`,
		`Folder: ${session.sessionManager.getCwd()}`,
		`Model: ${session.model?.id ?? "unavailable"} · Thinking: ${thinkingLabel(session.thinkingLevel, view)}`,
		`Last prompt: ${usage?.prompt ?? "unavailable"} · Target: ${session.model?.contextWindow ?? "unavailable"} tokens`,
		`Automatic folding · Credits this run: ${crocheCredits(usage)}`,
	].join("\n");
}
