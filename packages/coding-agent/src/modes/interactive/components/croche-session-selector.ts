// Croche's picker accepts opaque IDs. Pi's file, deletion and cross-folder controls do not apply.
import {
	Container,
	type Focusable,
	fuzzyFilter,
	getKeybindings,
	Input,
	SelectList,
	Text,
} from "@earendil-works/pi-tui";
import type { CrocheRow } from "../croche.ts";
import { getSelectListTheme, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint } from "./keybinding-hints.ts";

export class CrocheSessionSelector extends Container implements Focusable {
	private readonly input = new Input();
	private readonly results = new Container();
	private list: SelectList;
	private readonly filter: (query: string) => SelectList;

	get focused(): boolean {
		return this.input.focused;
	}
	set focused(value: boolean) {
		this.input.focused = value;
	}

	constructor(rows: CrocheRow[], current: string | undefined, finish: (id?: string) => void) {
		super();
		this.addChild(new DynamicBorder());
		this.addChild(new Text(`${theme.bold("Resume Session (Current Folder)")} · Search name, date or ID`, 1, 0));
		this.addChild(this.input);
		this.addChild(this.results);
		this.addChild(
			new Text(`${keyHint("tui.select.confirm", "resume")} · ${keyHint("tui.select.cancel", "cancel")}`, 1, 0),
		);
		this.addChild(new DynamicBorder());
		const items = rows.map(({ id, name, used }) => ({
			value: id,
			label: `${id === current ? "* " : ""}${name || "Unnamed"} · ${new Date(used).toISOString().slice(0, 10)} · ${id.slice(0, 8)}`,
		}));
		this.filter = (query) => {
			const matches = query ? fuzzyFilter(items, query, (item) => item.label) : items;
			const list = new SelectList(
				matches,
				10,
				{ ...getSelectListTheme(), noMatch: () => theme.fg("dim", "  No matching sessions") },
				{ maxPrimaryColumnWidth: 180 },
			);
			list.onSelect = (item) => finish(item.value);
			list.onCancel = () => finish();
			this.results.clear();
			this.results.addChild(list);
			return list;
		};
		this.list = this.filter("");
	}

	handleInput(data: string): void {
		const kb = getKeybindings();
		if (
			kb.matches(data, "tui.select.up") ||
			kb.matches(data, "tui.select.down") ||
			kb.matches(data, "tui.select.pageUp") ||
			kb.matches(data, "tui.select.pageDown") ||
			kb.matches(data, "tui.select.confirm") ||
			kb.matches(data, "tui.select.cancel")
		) {
			this.list.handleInput(data);
			return;
		}
		const before = this.input.getValue();
		this.input.handleInput(data);
		if (before !== this.input.getValue()) this.list = this.filter(this.input.getValue());
	}
}
