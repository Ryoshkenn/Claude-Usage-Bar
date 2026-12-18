import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_TYPES, STORAGE_KEYS } from "../shared/constants";
import { createThreadStoreWriter, handleThreadStoreMessage } from "../shared/threadStore";
import {
  applyThreadSidebar,
  formatThreadAgo,
  handleThreadTimesMessage,
  initThreadSidebar,
  PINNED_LIMIT,
  PINNED_MORE_ID,
  placeThreadRows,
  readRowStatus,
  resetThreadSidebarForTests,
  syncThreadSidebar,
  syncThreadSidebarTheme,
  threadDateGroup,
  threadDisplayOrder,
  threadWhenText,
  TOAST_ID,
  TOP_ACTIONS_ID,
  TOP_ROW_ID,
  UNDO_TOAST_MS,
  type ThreadGroup,
  type ThreadRowInfo,
} from "../content/threadSidebar";

interface RowSpec {
  key: string;
  status?: string;
  unreadMark?: boolean;
  current?: boolean;
  icon?: boolean;
}

interface ProjectSpec {
  id: string;
  name: string;
  expanded?: boolean;
  threads?: RowSpec[];
}

interface SidebarSpec {
  groups: { label: [string, string]; rows: RowSpec[] }[];
  pinned?: RowSpec[];
  pinnedProjects?: boolean;
  // Projects in Claude's Projects section; an expanded one lists its chats.
  projects?: ProjectSpec[];
  pinnedCollapsed?: boolean;
  scheduledDot?: boolean;
  claudeSearchBar?: boolean;
  // Oct 2026 markup: the New link itself is .shrink-0 and Search is a row
  // beside it (Ctrl+K) rather than a bar.
  searchRow?: boolean;
  // Claude Code sessions, in their own list beside the chat one. With
  // `codeMode` that list is the one showing and the chat list is hidden.
  codeGroups?: { label: [string, string]; rows: RowSpec[] }[];
  codeMode?: boolean;
}

const idOf = (key: string): string => key.slice(key.indexOf(":") + 1);

// Mirrors the structure of claude.ai's sidebar rows (data-row-key wrapper →
// [data-row] → main button + trailing decoration + hover actions).
const rowHtml = ({ key, status, unreadMark, current, icon }: RowSpec): string => {
  const id = idOf(key);
  const href = key.startsWith("cowork:")
    ? `/cowork/${id}`
    : key.startsWith("project:")
      ? `/project/${id}`
      : key.startsWith("code:")
        ? `/code/${id}`
        : `/chat/${id}`;
  return `
    <div data-row-key="${key}" class="relative df-drag-shiftable">
      <div><div id="base-${id}">
        <div data-row="" class="group hit-row">
          <a href="${href}" data-row-main-button=""${current ? ' aria-current="page"' : ""}>
            ${icon ? '<span class="df-leading-slot"><span data-cds="Icon"></span></span>' : ""}
            <span data-row-label="${icon ? "" : "iconless"}"><span class="dframe-fade-label"><span>Title ${id}</span></span></span>
          </a>
          ${status ? `<span data-row-decoration=""><span class="status-dot" data-kind="${status}"></span></span>` : ""}
          ${unreadMark ? "<span data-unread-mark></span>" : ""}
          <div><button type="button" aria-label="More options for ${id}"></button></div>
        </div>
      </div></div>
    </div>`;
};

// A project row as claude.ai draws it (Nov 2026): the project's own row, then,
// while expanded, its chats as list items keyed data-select-row-key and a
// "View all" item.
const projectThreadHtml = ({ key, status, current }: RowSpec): string => `
  <li data-select-row-key="${key}" data-multiselect-row="">
    <div><div id="base-${idOf(key)}">
      <div data-row="" class="group hit-row">
        <a href="/chat/${idOf(key)}" data-row-main-button=""${current ? ' aria-current="page"' : ""}>
          <span data-row-label="iconless"><span><span>Title ${idOf(key)}</span></span></span>
        </a>
        ${status ? `<span data-row-decoration=""><span class="status-dot" data-kind="${status}"></span></span>` : ""}
        <div><button type="button" aria-label="More options for ${idOf(key)}"></button></div>
      </div>
    </div></div>
  </li>`;

const projectHtml = ({ id, name, expanded, threads = [] }: ProjectSpec): string => `
  <div data-row-key="project:${id}" data-jump-hint-row="" class="relative df-drag-shiftable">
    <div data-group-list="${id}" data-group-label="${name}">
      <div id="base-project-${id}"><div class="relative"><div data-row="">
        <a href="/project/${id}" data-row-main-button="" aria-label="${name}">
          <span class="df-leading-slot"><span role="button" data-container-icon="" aria-expanded="${expanded ? "true" : "false"}"></span></span>
          <span data-row-label="">${name}</span>
        </a>
      </div></div></div>
      ${
        expanded
          ? `<div style="opacity: 1; height: auto;"><div><ul data-select-domain="accordion:project:${id}">${threads.map(projectThreadHtml).join("")}<li><button type="button" data-row="" data-row-main-button="">View all</button></li></ul></div></div>`
          : ""
      }
    </div>
  </div>`;

const labelHtml = (key: string, name: string): string => `
  <div data-row-key="${key}" class="df-drag-shiftable">
    <div data-sidebar-group-label="">
      <button type="button" data-group-toggle="" aria-expanded="true"><span data-group-name="">${name}</span></button>
      <div><button type="button" data-cds-icon-only="" aria-label="Search" aria-keyshortcuts="Control+Shift+k"></button></div>
    </div>
  </div>`;

const pinnedHtml = ({ pinned = [], pinnedProjects, projects, pinnedCollapsed }: SidebarSpec): string => `
  <div data-testid="sidebar-pinned" data-pinned-list="" class="flex flex-col gap-px">
    <div><div data-sidebar-group-label="">
      <button type="button" data-group-toggle="" aria-expanded="${pinnedCollapsed ? "false" : "true"}"><span data-group-name="">Pinned</span></button>
    </div></div>
    <div data-testid="sidebar-pinned-leading">
      ${
        pinnedProjects
          ? `<div data-row-key="section:home-projects"><div data-testid="sidebar-projects">${rowHtml({ key: "project:p1", icon: true })}${rowHtml({ key: "project:p2", icon: true })}</div></div>`
          : projects
            ? `<div data-row-key="section:home-projects"><div data-testid="sidebar-projects">${projects.map(projectHtml).join("")}</div></div>`
            : ""
      }
    </div>
    <div class="flex flex-col">${pinned.map(rowHtml).join("")}</div>
  </div>`;

const groupsHtml = (groups: SidebarSpec["groups"]): string =>
  groups.map(({ label, rows }) => `${labelHtml(...label)}<div class="contents">${rows.map(rowHtml).join("")}</div>`).join("");

// Wrappers above the lists are display:contents in claude.ai, which makes the
// scroll column the nearest real box holding both pinned and recents.
const mountSidebar = (spec: SidebarSpec) => {
  const newHref = spec.codeMode ? "/code" : "/new";
  document.body.innerHTML = `
    <aside aria-label="Sidebar">
      <div data-testid="sidebar">
        ${
          spec.claudeSearchBar
            ? '<div id="search-host"><button type="button" aria-keyshortcuts="Control+Shift+k"><span>Search</span></button></div>'
            : ""
        }
        ${
          spec.searchRow
            ? `<div class="shrink-0" id="new-host"><div class="contents"><a href="${newHref}" class="w-full shrink-0" data-row="" data-row-main-button="" aria-keyshortcuts="Control+Shift+o">New</a></div><button type="button" id="search-row" class="w-full shrink-0" data-row="" data-row-main-button="" data-row-nav="" aria-keyshortcuts="Control+k">Search</button></div>`
            : `<div class="shrink-0" id="new-host"><div class="contents"><a href="${newHref}" data-row="" data-row-main-button="" aria-keyshortcuts="Control+Shift+o">New</a></div></div>`
        }
        <div class="dframe-nav-scroll" id="nav-scroll">
          <div data-testid="nav-pin-rows">
            <div data-row=""><a href="/cowork/projects" data-row-main-button="" data-nav-item="projects">Projects</a></div>
            <div data-row="">
              <a href="/scheduled-task" data-row-main-button="" data-nav-item="scheduled">Scheduled</a>
              ${spec.scheduledDot ? '<span data-row-decoration=""><span class="status-dot" data-kind="ready"></span></span>' : ""}
            </div>
            <div data-nav-end-spacer="true"></div>
          </div>
          <div class="dframe-recents-by-mode" data-mode="${spec.codeMode ? "code" : "cowork"}" style="display: contents">
            <div data-kind="cowork" style="${spec.codeMode ? "display: none !important;" : "display: contents"}">
              <div data-first-paint-hold="released" style="display: contents">
                ${spec.pinned || spec.pinnedProjects || spec.projects ? pinnedHtml(spec) : ""}
                <div data-testid="sidebar-recents" data-recents-list="" class="df-recents-anchor">
                  <div class="group/section relative isolate flex flex-col gap-px">
                    ${groupsHtml(spec.groups)}
                  </div>
                </div>
              </div>
            </div>
            ${
              spec.codeGroups
                ? `<div data-kind="code" class="df-session-list" style="${spec.codeMode ? "display: contents" : "display: none !important;"}">
                    <div style="display: contents">
                      <div data-testid="sidebar-pinned" id="code-pinned" class="flex flex-col gap-px"></div>
                      <div data-testid="sidebar-recents" id="code-recents" class="df-recents-anchor">
                        <div class="group/section relative isolate flex flex-col gap-px">${groupsHtml(spec.codeGroups)}</div>
                      </div>
                    </div>
                  </div>`
                : ""
            }
          </div>
        </div>
      </div>
    </aside>`;
  return {
    sidebar: document.querySelector<HTMLElement>('[data-testid="sidebar"]')!,
    column: document.getElementById("nav-scroll")!,
    recents: document.querySelector<HTMLElement>('[data-testid="sidebar-recents"]')!,
    nav: document.querySelector<HTMLElement>('[data-testid="nav-pin-rows"]')!,
    newLink: document.querySelector<HTMLAnchorElement>('a[href="/new"]')!,
  };
};

const read = (rows: RowSpec[]): SidebarSpec => ({ groups: [{ label: ["label:unread-read", "Read"], rows }] });
const rowEl = (key: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-row-key="${key}"], li[data-select-row-key="${key}"]`)!;
const placementOf = (key: string): string | null => rowEl(key).getAttribute("data-cub-thread");
const orderOf = (key: string): number => Number(rowEl(key).style.order);
const projectOf = (key: string): string | null | undefined => rowEl(key).querySelector(".cub-thread-project")?.textContent;
const whenOf = (key: string): string | null | undefined => rowEl(key).querySelector(".cub-thread-when")?.textContent;
const isCard = (key: string): boolean => rowEl(key).querySelector("[data-row]")!.hasAttribute("data-cub-thread-card");
const isSlim = (key: string): boolean => rowEl(key).querySelector("[data-row]")!.hasAttribute("data-cub-thread-slim");
const isFolded = (key: string): boolean => rowEl(key).hasAttribute("data-cub-thread-fold");
const groupHeader = (group: ThreadGroup): HTMLButtonElement | null =>
  document.getElementById(`cub-thread-group-${group}`) as HTMLButtonElement | null;
const headerText = (group: ThreadGroup): string | null | undefined => groupHeader(group)?.textContent;
const groupHeaders = (): string[] =>
  [...document.querySelectorAll<HTMLElement>(".cub-thread-group")].map((header) => header.dataset.group ?? "");
const settleButton = (key: string): HTMLButtonElement => rowEl(key).querySelector<HTMLButtonElement>(".cub-thread-settle")!;
const toast = (): HTMLElement | null => document.getElementById(TOAST_ID);
const pinnedMore = (): HTMLButtonElement | null => document.getElementById(PINNED_MORE_ID) as HTMLButtonElement | null;
// Local noon, so a test's "today" and "yesterday" don't depend on the time zone.
const NOON = new Date(2026, 9, 21, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const uuid = (n: number): string => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const flushObservers = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};
const postTimes = (items: { id: string; createdAt?: number; updatedAt?: number }[]): void =>
  handleThreadTimesMessage(new MessageEvent("message", { data: { type: MESSAGE_TYPES.threadTimes, items }, source: window }));
const stopWorking = (key: string): void => {
  rowEl(key).querySelector("[data-row-decoration]")?.remove();
};

// jsdom has no layout; give Claude's search bar the box a real one would have.
const layOutSearchBar = (): HTMLElement => {
  const button = document.querySelector<HTMLElement>("#search-host > button")!;
  button.getClientRects = () => [new DOMRect(0, 0, 260, 32)] as unknown as DOMRectList;
  button.getBoundingClientRect = () => new DOMRect(0, 0, 260, 32);
  document.querySelector("aside")!.getBoundingClientRect = () => new DOMRect(0, 0, 300, 900);
  return document.getElementById("search-host")!;
};

const ten = Array.from({ length: 10 }, (_, i) => ({ key: `chat:c${i}` }));
const NOW = new Date("2026-10-21T12:00:00Z").getTime();

beforeEach(() => {
  history.replaceState(null, "", "/new");
});

afterEach(async () => {
  resetThreadSidebarForTests();
  // Teardown sends the worker a last message (forget places); let its reply
  // land while the chrome mock still exists.
  await new Promise((resolve) => setTimeout(resolve, 0));
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("placeThreadRows", () => {
  const row = (partial: Partial<ThreadRowInfo> = {}): ThreadRowInfo => ({
    label: false,
    status: null,
    current: false,
    ...partial,
  });

  it("settles everything without activity, and cards live and open threads with no cap", () => {
    const rows = [row(), row({ open: true }), row({ status: "working" }), row(), row({ open: true })];
    expect(placeThreadRows(rows)).toEqual(["settled", "open", "live", "settled", "open"]);
    const many = Array.from({ length: 40 }, () => row({ open: true }));
    expect(placeThreadRows(many).every((placement) => placement === "open")).toBe(true);
  });

  it("lifts the open thread out of a folded Settled section, not an open one", () => {
    const rows = [row({ current: true }), row()];
    expect(placeThreadRows(rows, true)).toEqual(["open", "settled"]);
    expect(placeThreadRows(rows, false)).toEqual(["settled", "settled"]);
    expect(placeThreadRows([row({ current: true, settled: true })], true)).toEqual(["settled"]);
  });

  it("keeps a thread settled by hand there, even while Claude marks it", () => {
    expect(placeThreadRows([row({ settled: true, status: "unread" })])).toEqual(["settled"]);
  });

  it("keeps only the first group label", () => {
    const rows = [row({ label: true }), row({ open: true }), row({ label: true }), row()];
    expect(placeThreadRows(rows)).toEqual(["label", "open", "label-hidden", "settled"]);
  });

  it("keeps pinned threads in the Pinned section, live or not", () => {
    const rows = [row({ hidden: true }), row({ pinned: true }), row({ pinned: true, status: "working" }), row({ open: true }), row()];
    expect(placeThreadRows(rows)).toEqual(["hidden", "pinned", "pinned", "open", "settled"]);
  });
});

describe("threadDisplayOrder", () => {
  it("keeps Claude's order when nothing has a timestamp", () => {
    expect(threadDisplayOrder([{}, {}, {}], "edited")).toEqual([0, 1, 2]);
  });

  it("sorts by last activity, counting local activity, for newest edited", () => {
    const entries = [{ updatedAt: 300 }, { updatedAt: 200 }, { updatedAt: 100, activityAt: 900 }];
    expect(threadDisplayOrder(entries, "edited")).toEqual([2, 0, 1]);
  });

  it("sorts by creation for newest created", () => {
    const entries = [{ createdAt: 10, updatedAt: 300 }, { createdAt: 30, updatedAt: 200 }, { createdAt: 20 }];
    expect(threadDisplayOrder(entries, "created")).toEqual([1, 2, 0]);
  });

  it("keeps a row without a timestamp beside the row Claude put above it", () => {
    const entries = [{ updatedAt: 100 }, {}, { updatedAt: 500 }];
    expect(threadDisplayOrder(entries, "edited")).toEqual([2, 0, 1]);
  });
});

describe("threadDateGroup", () => {
  it("files a time under Today, Yesterday, the previous 7 or 30 days, or Older, by local day", () => {
    // Local midnights counted in calendar days, so a daylight-saving change
    // inside the span (October in the southern hemisphere) doesn't shift them.
    const daysBack = (n: number) => new Date(2026, 9, 21 - n).getTime();
    const midnight = daysBack(0);
    expect(threadDateGroup(NOON - HOUR, NOON)).toBe("today");
    expect(threadDateGroup(midnight, NOON)).toBe("today");
    expect(threadDateGroup(midnight - 1, NOON)).toBe("yesterday");
    expect(threadDateGroup(daysBack(1), NOON)).toBe("yesterday");
    expect(threadDateGroup(daysBack(1) - 1, NOON)).toBe("week");
    expect(threadDateGroup(daysBack(7), NOON)).toBe("week");
    expect(threadDateGroup(daysBack(8), NOON)).toBe("month");
    expect(threadDateGroup(daysBack(30), NOON)).toBe("month");
    expect(threadDateGroup(daysBack(31), NOON)).toBe("older");
    // Not known yet: Older.
    expect(threadDateGroup(undefined, NOON)).toBe("older");
    expect(threadDateGroup(NOON + HOUR, NOON)).toBe("today");
  });
});

describe("row status and labels", () => {
  it("maps Claude's status dots onto thread states", () => {
    for (const [kind, expected] of [
      ["running", "working"],
      ["clay", "working"],
      ["awaiting", "awaiting"],
      ["error", "error"],
      ["ready", "done"],
      ["unread", "unread"],
    ] as const) {
      mountSidebar(read([{ key: "chat:a", status: kind }]));
      expect(readRowStatus(rowEl("chat:a"))).toBe(expected);
    }
  });

  it("reads the unread mark and prefers the state that needs the user", () => {
    mountSidebar(read([{ key: "chat:a", unreadMark: true }]));
    expect(readRowStatus(rowEl("chat:a"))).toBe("unread");
    rowEl("chat:a").insertAdjacentHTML("beforeend", '<span class="status-dot" data-kind="awaiting"></span>');
    expect(readRowStatus(rowEl("chat:a"))).toBe("awaiting");
  });

  it("formats ages and live states like T3", () => {
    expect(formatThreadAgo(31_000)).toBe("31s");
    expect(formatThreadAgo(12 * 60_000)).toBe("12m");
    expect(formatThreadAgo(17 * 3_600_000)).toBe("17h");
    expect(formatThreadAgo(3 * 86_400_000)).toBe("3d");
    expect(formatThreadAgo(15 * 86_400_000)).toBe("2w");
    expect(threadWhenText("working", { workingSince: NOW - 12 * 60_000 }, undefined, NOW)).toBe("Working 12m");
    expect(threadWhenText("awaiting", { awaitingSince: NOW - 31_000 }, undefined, NOW)).toBe("Waiting 31s");
    expect(threadWhenText("done", undefined, undefined, NOW)).toBe("Done");
    expect(threadWhenText(null, undefined, { updatedAt: NOW - 11 * 60_000 }, NOW)).toBe("11m");
    expect(threadWhenText(null, undefined, undefined, NOW)).toBe("");
  });
});

describe("thread sidebar DOM", () => {
  it("does nothing while the option is off", () => {
    const { column } = mountSidebar({ ...read(ten), pinned: [{ key: "chat:p" }], pinnedProjects: true });
    const before = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
    expect(column.hasAttribute("data-cub-threads")).toBe(false);
  });

  it("starts with everything settled under a date header", () => {
    const { column, recents } = mountSidebar(read(ten));
    syncThreadSidebar({ threadSidebar: true });

    expect(column.getAttribute("data-cub-threads")).toBe("on");
    expect(recents.hasAttribute("data-cub-thread-flat")).toBe(true);
    expect(placementOf("label:unread-read")).toBe("label");
    expect(ten.every(({ key }) => placementOf(key) === "settled")).toBe(true);
    expect(ten.some(({ key }) => isCard(key) || isSlim(key))).toBe(false);
    expect(rowEl("chat:c0").querySelector(".cub-thread-meta")).toBeNull();
    expect(document.querySelector("[data-group-name]")!.getAttribute("data-cub-thread-label")).toBe("Threads");

    // No times known yet: all under Older, which as the newest group starts open.
    expect(groupHeaders()).toEqual(["older"]);
    const header = groupHeader("older")!;
    expect(header.parentElement).toBe(recents);
    expect(header.querySelector(".cub-thread-group-label")!.textContent).toBe("Older");
    expect(header.querySelector(".cub-thread-group-count")!.textContent).toBe("10");
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(Number(header.style.order)).toBeLessThan(orderOf("chat:c0"));
    expect(orderOf("chat:c0")).toBeGreaterThan(orderOf("label:unread-read"));
    expect(orderOf("chat:c0")).toBeLessThan(orderOf("chat:c1"));
    expect(ten.some(({ key }) => isFolded(key))).toBe(false);

    header.click();
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(ten.every(({ key }) => isFolded(key))).toBe(true);
  });

  it("opens a thread as a card while it's live, then keeps it as a slim row", async () => {
    mountSidebar(read(ten));
    syncThreadSidebar({ threadSidebar: true });

    rowEl("chat:c3").querySelector("[data-row]")!.insertAdjacentHTML(
      "beforeend",
      '<span data-row-decoration=""><span class="status-dot" data-kind="running"></span></span>',
    );
    await flushObservers();
    expect(placementOf("chat:c3")).toBe("live");
    expect(isCard("chat:c3")).toBe(true);
    expect(whenOf("chat:c3")).toMatch(/^Working/);
    expect(rowEl("chat:c3").querySelector('.cub-thread-meta[data-density="card"]')).not.toBeNull();
    // No kind chip any more.
    expect(rowEl("chat:c3").querySelector(".cub-thread-chip, .cub-thread-kind")).toBeNull();

    // Seen finished, it stays open, as a quiet slim row rather than a card.
    history.replaceState(null, "", "/chat/c3");
    stopWorking("chat:c3");
    await flushObservers();
    history.replaceState(null, "", "/new");
    applyThreadSidebar();
    expect(placementOf("chat:c3")).toBe("open");
    expect(isCard("chat:c3")).toBe(false);
    expect(isSlim("chat:c3")).toBe(true);
    expect(orderOf("chat:c3")).toBeLessThan(Number(groupHeader("older")!.style.order));
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("9");
  });

  it("opens every thread that changed after it started, with no cap", () => {
    const keys = Array.from({ length: 20 }, (_, n) => `chat:${uuid(n)}`);
    mountSidebar(read(keys.map((key) => ({ key }))));
    syncThreadSidebar({ threadSidebar: true });
    const later = Date.now() + 60_000;
    postTimes(keys.map((key, n) => ({ id: key.slice(5), updatedAt: later - n * 1_000 })));

    expect(keys.every((key) => placementOf(key) === "open" && isSlim(key))).toBe(true);
    expect(groupHeaders()).toEqual([]);
    // A quiet row shows its age on the right.
    expect(whenOf(keys[0])).toMatch(/^\d+(s|m)$/);
    expect(rowEl(keys[0]).querySelector('.cub-thread-meta[data-density="slim"]')).not.toBeNull();
  });

  it("puts a working card on top, then the quiet rows under a divider", async () => {
    history.replaceState(null, "", "/chat/b");
    mountSidebar(read([{ key: "chat:a", status: "running" }, { key: "chat:b", status: "running" }, ...ten]));
    syncThreadSidebar({ threadSidebar: true });
    stopWorking("chat:b");
    await flushObservers();
    history.replaceState(null, "", "/new");
    applyThreadSidebar();

    expect(placementOf("chat:a")).toBe("live");
    expect(placementOf("chat:b")).toBe("open");
    expect(isCard("chat:a")).toBe(true);
    expect(isSlim("chat:b")).toBe(true);
    expect(orderOf("chat:a")).toBeLessThan(orderOf("chat:b"));
    expect(rowEl("chat:a").querySelector('.cub-thread-when[data-state="working"]')).not.toBeNull();
    expect(rowEl("chat:b").hasAttribute("data-cub-thread-first")).toBe(true);
    expect(rowEl("chat:a").hasAttribute("data-cub-thread-first")).toBe(false);
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("10");
  });

  it("groups settled threads by the time the current sort uses, and remembers which groups are open", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const midnight = new Date(2026, 9, 21).getTime();
    mountSidebar(read([0, 1, 2, 3].map((n) => ({ key: `chat:${uuid(n)}` }))));
    postTimes([
      { id: uuid(0), createdAt: NOON - 40 * DAY, updatedAt: NOON - 2 * HOUR },
      { id: uuid(1), createdAt: NOON - 3 * HOUR, updatedAt: NOON - 2 * HOUR },
      { id: uuid(2), createdAt: NOON - 20 * DAY, updatedAt: midnight - 2 * HOUR },
      // uuid(3): nothing known.
    ]);
    syncThreadSidebar({ threadSidebar: true, threadSidebarSort: "edited" });

    expect(groupHeaders()).toEqual(["today", "yesterday", "older"]);
    expect([0, 1, 2, 3].map((n) => placementOf(`chat:${uuid(n)}`))).toEqual(["settled", "settled", "settled", "settled"]);
    // Today, the newest, is open; the rest start closed.
    expect(isFolded(`chat:${uuid(0)}`)).toBe(false);
    expect(isFolded(`chat:${uuid(1)}`)).toBe(false);
    expect(isFolded(`chat:${uuid(2)}`)).toBe(true);
    expect(isFolded(`chat:${uuid(3)}`)).toBe(true);
    expect(groupHeader("today")!.querySelector(".cub-thread-group-count")!.textContent).toBe("2");
    expect(orderOf(`chat:${uuid(0)}`)).toBeLessThan(Number(groupHeader("yesterday")!.style.order));
    expect(Number(groupHeader("yesterday")!.style.order)).toBeLessThan(orderOf(`chat:${uuid(2)}`));
    expect(orderOf(`chat:${uuid(2)}`)).toBeLessThan(Number(groupHeader("older")!.style.order));

    groupHeader("older")!.click();
    expect(isFolded(`chat:${uuid(3)}`)).toBe(false);

    // By creation instead: uuid(0) was made 40 days ago, uuid(2) 20.
    syncThreadSidebar({ threadSidebar: true, threadSidebarSort: "created" });
    expect(groupHeaders()).toEqual(["today", "month", "older"]);
    expect(groupHeader("today")!.querySelector(".cub-thread-group-count")!.textContent).toBe("1");
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("2");
    // Opened by hand, Older stays open.
    expect(groupHeader("older")!.getAttribute("aria-expanded")).toBe("true");
    expect(isFolded(`chat:${uuid(0)}`)).toBe(false);
    expect(isFolded(`chat:${uuid(2)}`)).toBe(true);
    vi.useRealTimers();
  });

  it("keeps the thread you're on in sight while its date group is folded", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const keys = Array.from({ length: 10 }, (_, n) => `chat:${uuid(n)}`);
    mountSidebar(read(keys.map((key) => ({ key }))));
    postTimes(keys.map((key, n) => ({ id: key.slice(5), updatedAt: n < 5 ? NOON - HOUR - n : NOON - 40 * DAY - n })));
    history.replaceState(null, "", `/chat/${uuid(7)}`);
    syncThreadSidebar({ threadSidebar: true });

    expect(groupHeader("older")!.getAttribute("aria-expanded")).toBe("false");
    expect(placementOf(keys[7])).toBe("open");
    expect(isSlim(keys[7])).toBe(true);
    expect(rowEl(keys[7]).querySelector("[data-row]")!.hasAttribute("data-cub-thread-current")).toBe(true);
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("4");

    // Opened, its group shows it where it is instead.
    groupHeader("older")!.click();
    expect(placementOf(keys[7])).toBe("settled");
    expect(isFolded(keys[7])).toBe(false);
    vi.useRealTimers();
  });

  it("brings a group's rows into view when it's opened over a long list", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const midnight = new Date(2026, 9, 21).getTime();
    const keys = Array.from({ length: 10 }, (_, n) => `chat:${uuid(n)}`);
    const { column } = mountSidebar(read(keys.map((key) => ({ key }))));
    postTimes(keys.map((key, n) => ({ id: key.slice(5), updatedAt: n < 4 ? NOON - HOUR - n : midnight - HOUR - n })));
    column.style.overflowY = "auto";
    Object.defineProperty(column, "scrollHeight", { value: 2_000 });
    Object.defineProperty(column, "clientHeight", { value: 600 });
    column.getBoundingClientRect = () => new DOMRect(0, 100, 300, 600);
    const scrollBy = vi.fn();
    column.scrollBy = scrollBy as unknown as HTMLElement["scrollBy"];
    syncThreadSidebar({ threadSidebar: true });

    rowEl(keys[4]).getBoundingClientRect = () => new DOMRect(0, 900, 300, 32);
    groupHeader("yesterday")!.click();
    expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 900 - 100 - 2 }));

    // Already in view: nothing to do.
    groupHeader("yesterday")!.click();
    rowEl(keys[4]).getBoundingClientRect = () => new DOMRect(0, 300, 300, 32);
    groupHeader("yesterday")!.click();
    expect(scrollBy).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("paints the date headers in the sidebar's own colour", () => {
    const { column } = mountSidebar(read(ten.slice(0, 3)));
    document.querySelector("aside")!.style.backgroundColor = "rgb(31, 30, 29)";
    column.style.backgroundColor = "rgba(255, 255, 255, 0.05)";
    syncThreadSidebar({ threadSidebar: true });
    expect(groupHeader("older")!.style.getPropertyValue("--cub-thread-bar-bg")).toBe(
      "linear-gradient(rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.05)), rgb(31, 30, 29)",
    );
  });

  it("treats rows in Claude's unread group as live", () => {
    mountSidebar({
      groups: [
        { label: ["label:unread-unread", "Unread"], rows: [{ key: "chat:u1" }] },
        { label: ["label:unread-read", "Read"], rows: ten.slice(0, 4) },
      ],
    });
    syncThreadSidebar({ threadSidebar: true });
    expect(placementOf("chat:u1")).toBe("live");
    expect(whenOf("chat:u1")).toBe("Unread");
    expect(placementOf("label:unread-read")).toBe("label-hidden");
  });

  it("lists the chats inside expanded projects as threads, with the project's name on their cards", () => {
    mountSidebar({
      ...read(ten.slice(0, 4)),
      pinned: [{ key: "chat:p1", icon: true }],
      projects: [
        { id: "pa", name: "Math IA", expanded: true, threads: [{ key: "chat:pa1", status: "running" }, { key: "chat:pa2" }] },
        // Pinned on its own too: it shows once, as the pinned row.
        { id: "pb", name: "Essays", expanded: true, threads: [{ key: "chat:p1" }] },
        { id: "pc", name: "Closed", expanded: false },
      ],
    });
    const before = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: true });

    // Working: a live card, under the Pinned section, labelled with its project.
    expect(placementOf("chat:pa1")).toBe("live");
    expect(isCard("chat:pa1")).toBe(true);
    expect(projectOf("chat:pa1")).toBe("Math IA");
    expect(whenOf("chat:pa1")).toMatch(/^Working/);
    expect(rowEl("chat:pa1").querySelector(".cub-thread-settle")).not.toBeNull();
    const pinnedRow = document.querySelector<HTMLElement>('[data-row-key="chat:p1"]')!;
    expect(orderOf("chat:pa1")).toBeGreaterThan(Number(pinnedRow.style.order));
    // Quiet: settled like any other thread.
    expect(placementOf("chat:pa2")).toBe("settled");
    expect(orderOf("chat:pa2")).toBeGreaterThan(7_000_000);

    // The project's own row stays, in the Pinned section, with its chats
    // flattened out of it; "View all" is hidden.
    const holder = rowEl("project:pa");
    expect(holder.hasAttribute("data-cub-thread-flat")).toBe(true);
    expect(holder.querySelector("ul")!.hasAttribute("data-cub-thread-flat")).toBe(true);
    const head = document.getElementById("base-project-pa")!;
    expect(head.getAttribute("data-cub-thread")).toBe("pinned");
    expect(head.hasAttribute("data-cub-thread-off")).toBe(false);
    expect(Number(head.style.order)).toBeLessThan(orderOf("label:unread-read"));
    const viewAll = holder.querySelector("ul > li:not([data-select-row-key])")!;
    expect(viewAll.hasAttribute("data-cub-thread-off")).toBe(true);
    expect(rowEl("chat:pa1").hasAttribute("data-cub-thread-off")).toBe(false);
    // A collapsed project shows as its row alone.
    expect(rowEl("project:pc").hasAttribute("data-cub-thread-off")).toBe(false);
    expect(rowEl("project:pc").querySelector("[data-group-list]")!.getAttribute("data-cub-thread")).toBe("pinned");
    // The duplicate of the pinned chat stays out of sight.
    const duplicate = rowEl("project:pb").querySelector<HTMLElement>('li[data-select-row-key="chat:p1"]')!;
    expect(duplicate.getAttribute("data-cub-thread")).toBe("hidden");
    expect(rowEl("project:pb").querySelector("ul")!.hasAttribute("data-cub-thread-flat")).toBe(false);
    expect(document.getElementById("base-project-pb")!.getAttribute("data-cub-thread")).toBe("pinned");
    expect(pinnedRow.getAttribute("data-cub-thread")).toBe("pinned");

    // Collapsing a project moves its row's tags with it.
    rowEl("project:pa").querySelector("[data-group-list] > div:last-child")!.remove();
    applyThreadSidebar();
    expect(head.hasAttribute("data-cub-thread")).toBe(false);
    expect(head.style.order).toBe("");
    expect(rowEl("project:pa").querySelector("[data-group-list]")!.getAttribute("data-cub-thread")).toBe("pinned");

    // Turning off restores Claude's DOM.
    mountSidebar({
      ...read(ten.slice(0, 4)),
      pinned: [{ key: "chat:p1", icon: true }],
      projects: [
        { id: "pa", name: "Math IA", expanded: true, threads: [{ key: "chat:pa1", status: "running" }, { key: "chat:pa2" }] },
        { id: "pb", name: "Essays", expanded: true, threads: [{ key: "chat:p1" }] },
        { id: "pc", name: "Closed", expanded: false },
      ],
    });
    applyThreadSidebar();
    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
  });

  it("gathers pinned threads and projects in their own section above the threads", () => {
    mountSidebar({
      ...read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 5)]),
      pinned: [{ key: "chat:p1", icon: true }, { key: "cowork:cse_p2", icon: true, status: "awaiting" }],
      pinnedProjects: true,
    });
    syncThreadSidebar({ threadSidebar: true });

    const label = orderOf("label:unread-read");
    // Pinned and waiting on you: still in the Pinned section, leading it.
    expect(placementOf("cowork:cse_p2")).toBe("pinned");
    expect(rowEl("cowork:cse_p2").getAttribute("data-cub-thread-status")).toBe("awaiting");
    expect(whenOf("cowork:cse_p2")).toMatch(/^Waiting/);
    expect(isSlim("cowork:cse_p2")).toBe(true);
    expect(isCard("cowork:cse_p2")).toBe(false);
    expect(placementOf("chat:p1")).toBe("pinned");
    expect(isSlim("chat:p1")).toBe(true);
    // Pinned rows can't be settled.
    expect(rowEl("chat:p1").querySelector(".cub-thread-settle")).toBeNull();
    expect(rowEl("cowork:cse_p2").querySelector(".cub-thread-settle")).toBeNull();

    // Projects show as Claude's own rows, in Claude's order before the threads.
    const projectHead = (key: string) => rowEl(key).firstElementChild as HTMLElement;
    expect(projectHead("project:p1").getAttribute("data-cub-thread")).toBe("pinned");
    expect(projectHead("project:p2").getAttribute("data-cub-thread")).toBe("pinned");
    expect(rowEl("project:p1").hasAttribute("data-cub-thread-flat")).toBe(true);
    expect(placementOf("section:home-projects")).toBe("hidden");
    expect(rowEl("section:home-projects").hasAttribute("data-cub-thread-flat")).toBe(true);
    const pinnedOrder = ["cowork:cse_p2", "project:p1", "project:p2", "chat:p1"].map((key) =>
      key.startsWith("project:") ? Number(projectHead(key).style.order) : orderOf(key),
    );
    expect([...pinnedOrder].sort((a, b) => a - b)).toEqual(pinnedOrder);
    expect(Math.max(...pinnedOrder)).toBeLessThan(label);

    // The live thread is a card under the Threads heading.
    expect(placementOf("chat:w")).toBe("live");
    expect(orderOf("chat:w")).toBeGreaterThan(label);
    expect(placementOf("chat:c0")).toBe("settled");
    // Exactly the limit: nothing to show more of.
    expect(pinnedMore()).toBeNull();
    // Claude's Pinned heading stays as the section's heading.
    const pinnedLabel = document.querySelector('[data-testid="sidebar-pinned"] [data-sidebar-group-label]')!;
    expect(pinnedLabel.hasAttribute("data-cub-thread-hidden")).toBe(false);
  });

  it("shows at most four pinned items, live ones first, until Show all", () => {
    const keys = Array.from({ length: 6 }, (_, n) => `chat:pk${n}`);
    mountSidebar({
      ...read(ten.slice(0, 2)),
      pinned: keys.map((key, n) => (n === 4 ? { key, status: "awaiting" } : { key })),
    });
    syncThreadSidebar({ threadSidebar: true });

    expect(PINNED_LIMIT).toBe(4);
    const byOrder = () => [...keys].sort((a, b) => orderOf(a) - orderOf(b));
    expect(byOrder()).toEqual(["chat:pk4", "chat:pk0", "chat:pk1", "chat:pk2", "chat:pk3", "chat:pk5"]);
    expect(keys.filter(isFolded)).toEqual(["chat:pk3", "chat:pk5"]);
    const more = pinnedMore()!;
    expect(more.parentElement).toBe(document.querySelector('[data-testid="sidebar-pinned"]'));
    expect(more.textContent).toBe("Show all (6)");
    expect(more.getAttribute("aria-expanded")).toBe("false");

    more.click();
    expect(keys.filter(isFolded)).toEqual([]);
    expect(pinnedMore()!.textContent).toBe("Show less");
    expect(pinnedMore()!.getAttribute("aria-expanded")).toBe("true");

    pinnedMore()!.click();
    expect(keys.filter(isFolded)).toEqual(["chat:pk3", "chat:pk5"]);
  });

  it("orders cards by what needs you: waiting, then done, then working", async () => {
    mountSidebar({
      ...read([
        { key: "chat:work", status: "running" },
        { key: "chat:ready", status: "ready" },
        { key: "chat:ask", status: "awaiting" },
        { key: "chat:new", unreadMark: true },
        { key: "chat:broke", status: "error" },
        { key: "chat:idle" },
        ...ten.slice(0, 3),
      ]),
      pinned: [{ key: "chat:pin" }],
    });
    history.replaceState(null, "", "/chat/idle");
    syncThreadSidebar({ threadSidebar: true });
    history.replaceState(null, "", "/new");
    applyThreadSidebar();

    const rows = ["chat:pin", "chat:work", "chat:ready", "chat:ask", "chat:new", "chat:broke", "chat:idle"];
    const byOrder = [...rows].sort((a, b) => orderOf(a) - orderOf(b));
    expect(byOrder[0]).toBe("chat:pin");
    expect(byOrder.slice(1, 3).sort()).toEqual(["chat:ask", "chat:broke"]);
    expect(byOrder.slice(3, 5).sort()).toEqual(["chat:new", "chat:ready"]);
    expect(byOrder.slice(5)).toEqual(["chat:work", "chat:idle"]);
    expect(["chat:work", "chat:ready", "chat:ask", "chat:new", "chat:broke"].every(isCard)).toBe(true);
    expect(orderOf("chat:idle")).toBeLessThan(orderOf("chat:c0"));
  });

  it("keeps Claude's Pinned heading, collapsed or not", () => {
    mountSidebar({ ...read(ten.slice(0, 3)), pinnedCollapsed: true, pinned: [] });
    syncThreadSidebar({ threadSidebar: true });
    const pinnedLabel = document.querySelector('[data-testid="sidebar-pinned"] [data-sidebar-group-label]')!;
    expect(pinnedLabel.hasAttribute("data-cub-thread-hidden")).toBe(false);
  });

  it("shows Claude's nav rows as a strip of icons, with tooltips and their status dot", () => {
    const { nav } = mountSidebar({ ...read(ten.slice(0, 3)), scheduledDot: true });
    syncThreadSidebar({ threadSidebar: true });

    expect(nav.getAttribute("data-cub-thread-nav")).toBe("strip");
    const items = [...nav.querySelectorAll<HTMLElement>("[data-row]")];
    expect(items.map((item) => item.getAttribute("data-cub-thread-tip"))).toEqual(["Projects", "Scheduled"]);
    // Labels stay in the DOM, so the links keep their names.
    expect(items[0].querySelector("a")!.textContent).toBe("Projects");
    expect(nav.querySelector(".status-dot")).not.toBeNull();
    // Nothing of ours inside: no fold toggle any more.
    expect(nav.querySelector("button")).toBeNull();
    expect(nav.children).toHaveLength(3);
  });

  it("adds a search / sort / new-chat row in place of Claude's New row", () => {
    const { newLink, sidebar } = mountSidebar(read(ten.slice(0, 3)));
    syncThreadSidebar({ threadSidebar: true });

    const top = document.getElementById(TOP_ROW_ID)!;
    expect(top.parentElement!.id).toBe("new-host");
    expect(newLink.hasAttribute("data-cub-thread-hidden")).toBe(true);
    const aside = sidebar.closest("aside")!;
    expect(aside.getAttribute("data-cub-threads-theme")).toBe("dark");

    // No search button on screen: Claude's shortcut opens its search.
    const shortcuts = vi.fn();
    document.addEventListener("keydown", shortcuts);
    top.querySelector<HTMLButtonElement>(".cub-thread-search")!.click();
    expect(shortcuts).toHaveBeenCalledWith(expect.objectContaining({ key: "k", shiftKey: true }));
    document.removeEventListener("keydown", shortcuts);

    // With Claude's own search button showing, that's what gets pressed.
    const headingSearch = document.querySelector<HTMLElement>('[data-sidebar-group-label] [aria-label="Search"]')!;
    headingSearch.getClientRects = () => [new DOMRect(0, 0, 24, 24)] as unknown as DOMRectList;
    const searchClicks = vi.fn();
    headingSearch.addEventListener("click", searchClicks);
    top.querySelector<HTMLButtonElement>(".cub-thread-search")!.click();
    expect(searchClicks).toHaveBeenCalledTimes(1);

    const newClicks = vi.fn((event: Event) => event.preventDefault());
    newLink.addEventListener("click", newClicks);
    top.querySelector<HTMLButtonElement>(".cub-thread-new")!.click();
    expect(newClicks).toHaveBeenCalledTimes(1);

    syncThreadSidebarTheme(true);
    expect(aside.getAttribute("data-cub-threads-theme")).toBe("light");
  });

  it("sits beside Claude's New row, not inside it, and drives its Search row", () => {
    const { newLink } = mountSidebar({ ...read(ten.slice(0, 3)), searchRow: true });
    const before = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: true });

    const top = document.getElementById(TOP_ROW_ID)!;
    expect(top.parentElement!.id).toBe("new-host");
    expect(newLink.contains(top)).toBe(false);
    expect(newLink.hasAttribute("data-cub-thread-hidden")).toBe(true);
    const searchRow = document.getElementById("search-row")!;
    expect(searchRow.hasAttribute("data-cub-thread-hidden")).toBe(true);

    const searchClicks = vi.fn();
    searchRow.addEventListener("click", searchClicks);
    top.querySelector<HTMLButtonElement>(".cub-thread-search")!.click();
    expect(searchClicks).toHaveBeenCalledTimes(1);

    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
  });

  it("takes the place of Claude's own search bar when the layout has one", () => {
    mountSidebar({ ...read(ten.slice(0, 3)), claudeSearchBar: true });
    const bar = layOutSearchBar();
    syncThreadSidebar({ threadSidebar: true });

    const top = document.getElementById(TOP_ROW_ID)!;
    expect(top.nextElementSibling).toBe(bar);
    expect(bar.hasAttribute("data-cub-thread-hidden")).toBe(true);
    expect(top.querySelector(".cub-thread-new")).not.toBeNull();
    expect(document.querySelector("aside")!.getAttribute("data-cub-threads-theme")).toBe("dark");
  });

  it("ignores a search control that isn't on screen", () => {
    mountSidebar({ ...read(ten.slice(0, 3)), claudeSearchBar: true });
    syncThreadSidebar({ threadSidebar: true });
    expect(document.getElementById(TOP_ROW_ID)!.parentElement!.id).toBe("new-host");
    expect(document.getElementById("search-host")!.hasAttribute("data-cub-thread-hidden")).toBe(false);
  });

  it("sorts from its own menu", () => {
    mountSidebar(read(ten.slice(0, 3)));
    syncThreadSidebar({ threadSidebar: true });
    const button = document.querySelector<HTMLButtonElement>(".cub-thread-sort-btn")!;
    const menu = document.querySelector<HTMLElement>(".cub-thread-menu")!;
    expect(menu.hidden).toBe(true);

    button.click();
    expect(menu.hidden).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const items = [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    expect(items.map((item) => item.textContent)).toEqual(["Newest edited", "Newest created"]);
    expect(items[0].getAttribute("aria-checked")).toBe("true");

    items[1].click();
    expect(menu.hidden).toBe(true);
    expect(items[1].getAttribute("aria-checked")).toBe("true");

    button.click();
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu.hidden).toBe(true);
    button.click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(menu.hidden).toBe(true);
  });

  it("settles a card by hand from its Settle button, until it has new activity", async () => {
    mountSidebar({ ...read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 4)]), pinned: [{ key: "chat:p1" }] });
    syncThreadSidebar({ threadSidebar: true });
    expect(rowEl("chat:p1").querySelector(".cub-thread-settle")).toBeNull();
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("4");

    const settle = rowEl("chat:w").querySelector<HTMLButtonElement>("[data-row] > .cub-thread-settle")!;
    expect(settle.textContent).toBe("Settle");
    settle.click();
    expect(placementOf("chat:w")).toBe("settled");
    // Filed under the day it last did something.
    expect(groupHeader("today")!.querySelector(".cub-thread-group-count")!.textContent).toBe("1");
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("4");
    expect(rowEl("chat:w").querySelector(".cub-thread-settle")).toBeNull();
    expect(toast()!.textContent).toBe("SettledUndo");
    expect(toast()!.getAttribute("role")).toBe("status");
    expect(toast()!.parentElement).toBe(document.querySelector('[data-testid="sidebar-recents"]'));

    // Finishing while you're elsewhere is new activity: it comes back, done.
    stopWorking("chat:w");
    await flushObservers();
    expect(placementOf("chat:w")).toBe("live");
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");
  });

  it("puts a settled thread back with Undo, done mark and all", async () => {
    mountSidebar(read([{ key: "chat:w", status: "running" }, { key: "chat:q", status: "running" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    stopWorking("chat:w");
    stopWorking("chat:q");
    await flushObservers();
    expect(whenOf("chat:w")).toMatch(/^Done/);

    settleButton("chat:w").click();
    expect(placementOf("chat:w")).toBe("settled");
    expect(rowEl("chat:w").hasAttribute("data-cub-thread-status")).toBe(false);

    toast()!.querySelector<HTMLButtonElement>(".cub-thread-toast-undo")!.click();
    expect(toast()).toBeNull();
    expect(placementOf("chat:w")).toBe("live");
    expect(isCard("chat:w")).toBe(true);
    expect(whenOf("chat:w")).toMatch(/^Done/);
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("3");

    // One toast at a time: a second settle replaces the first one's, and Undo
    // only brings back the last.
    settleButton("chat:w").click();
    settleButton("chat:q").click();
    expect(document.querySelectorAll(`#${TOAST_ID}`)).toHaveLength(1);
    toast()!.querySelector<HTMLButtonElement>(".cub-thread-toast-undo")!.click();
    expect(placementOf("chat:q")).toBe("live");
    expect(placementOf("chat:w")).toBe("settled");
  });

  it("lets the Undo toast go after a few seconds", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    settleButton("chat:w").click();
    vi.advanceTimersByTime(UNDO_TOAST_MS - 100);
    expect(toast()).not.toBeNull();
    vi.advanceTimersByTime(200);
    expect(toast()).toBeNull();
    expect(placementOf("chat:w")).toBe("settled");
    vi.useRealTimers();
  });

  it("brings back a task settled while running once it waits on you", async () => {
    mountSidebar(read([{ key: "cowork:t1", status: "running" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    rowEl("cowork:t1").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    expect(placementOf("cowork:t1")).toBe("settled");

    // A moment later it stops to ask for input.
    await new Promise((resolve) => setTimeout(resolve, 5));
    rowEl("cowork:t1").querySelector(".status-dot")!.setAttribute("data-kind", "awaiting");
    applyThreadSidebar();
    expect(placementOf("cowork:t1")).not.toBe("settled");
    expect(rowEl("cowork:t1").getAttribute("data-cub-thread-status")).toBe("awaiting");
  });

  it("settles the thread you're on too when asked", () => {
    history.replaceState(null, "", "/chat/c0");
    mountSidebar(read(ten.slice(0, 4)));
    syncThreadSidebar({ threadSidebar: true });
    groupHeader("older")!.click();
    expect(placementOf("chat:c0")).toBe("open");
    rowEl("chat:c0").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    expect(placementOf("chat:c0")).toBe("settled");
  });

  it("re-sorts by created or edited times from Claude's own list responses", () => {
    mountSidebar(read([0, 1, 2, 3].map((n) => ({ key: `chat:${uuid(n)}` }))));
    syncThreadSidebar({ threadSidebar: true, threadSidebarSort: "created" });
    // Changed after the view started, so all four are open.
    const at = Date.now() + 60_000;
    postTimes([
      { id: uuid(0), createdAt: at - 4_000_000, updatedAt: at - 1_000 },
      { id: uuid(1), createdAt: at - 1_000_000, updatedAt: at - 2_000 },
      { id: uuid(2), createdAt: at - 3_000_000, updatedAt: at - 3_000 },
      { id: uuid(3), createdAt: at - 2_000_000, updatedAt: at - 4_000 },
    ]);
    const byOrder = () => [0, 1, 2, 3].sort((a, b) => orderOf(`chat:${uuid(a)}`) - orderOf(`chat:${uuid(b)}`));
    expect(byOrder()).toEqual([1, 3, 2, 0]);

    syncThreadSidebar({ threadSidebar: true, threadSidebarSort: "edited" });
    expect(byOrder()).toEqual([0, 1, 2, 3]);
    expect(whenOf(`chat:${uuid(0)}`)).toMatch(/^\d+(s|m|h|d|w)$/);
  });

  it("ignores malformed probe messages", () => {
    mountSidebar(read(ten.slice(0, 2)));
    syncThreadSidebar({ threadSidebar: true, threadSidebarSort: "created" });
    handleThreadTimesMessage(
      new MessageEvent("message", {
        data: { type: MESSAGE_TYPES.threadTimes, items: [{ id: "c1", createdAt: "soon" }, { id: "<b>", createdAt: NOW }] },
        source: window,
      }),
    );
    handleThreadTimesMessage(new MessageEvent("message", { data: { type: "other", items: [] }, source: window }));
    expect(orderOf("chat:c0")).toBeLessThan(orderOf("chat:c1"));
  });

  it("marks a watched thread done when it stops working unseen, then a quiet row once it's opened", async () => {
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    expect(whenOf("chat:w")).toMatch(/^Working/);

    stopWorking("chat:w");
    await flushObservers();
    expect(placementOf("chat:w")).toBe("live");
    expect(isCard("chat:w")).toBe(true);
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");
    expect(whenOf("chat:w")).toMatch(/^Done/);

    // Opening it in a visible tab clears the mark, and the card goes slim.
    history.replaceState(null, "", "/chat/w");
    applyThreadSidebar();
    expect(rowEl("chat:w").hasAttribute("data-cub-thread-status")).toBe(false);
    expect(placementOf("chat:w")).toBe("open");
    expect(isCard("chat:w")).toBe(false);
    expect(isSlim("chat:w")).toBe(true);
    history.replaceState(null, "", "/new");
    applyThreadSidebar();
    expect(placementOf("chat:w")).toBe("open");
    expect(isSlim("chat:w")).toBe(true);
    expect(rowEl("chat:w").querySelector(".cub-thread-when")?.getAttribute("data-state")).not.toBe("done");
  });

  it("doesn't mark done a thread you were watching finish", async () => {
    history.replaceState(null, "", "/chat/w");
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    stopWorking("chat:w");
    await flushObservers();
    expect(rowEl("chat:w").hasAttribute("data-cub-thread-status")).toBe(false);
    expect(placementOf("chat:w")).toBe("open");
  });

  it("restores Claude's DOM exactly when turned off", async () => {
    mountSidebar({
      groups: [
        { label: ["label:unread-unread", "Unread"], rows: [{ key: "chat:u1" }] },
        { label: ["label:unread-read", "Read"], rows: [...ten, { key: "chat:w", status: "awaiting" }] },
      ],
      pinned: [{ key: "chat:p1", icon: true }, { key: "chat:p2" }, { key: "chat:p3" }, { key: "chat:p4", status: "running" }],
      projects: [
        { id: "pa", name: "Math IA", expanded: true, threads: [{ key: "chat:pa1", status: "running" }, { key: "chat:pa2" }] },
        { id: "pc", name: "Closed", expanded: false },
      ],
      scheduledDot: true,
    });
    history.replaceState(null, "", "/chat/c9");
    const before = document.body.innerHTML;

    syncThreadSidebar({ threadSidebar: true });
    postTimes([{ id: "c4", updatedAt: NOW }]);
    document.querySelector<HTMLButtonElement>(".cub-thread-group")!.click();
    pinnedMore()!.click();
    settleButton("chat:w").click();
    expect(toast()).not.toBeNull();
    syncThreadSidebarTheme(true);
    expect(document.querySelector("[data-cub-thread-tip]")).not.toBeNull();
    expect(document.querySelector("[data-cub-thread-fold], [data-cub-thread-slim], [data-cub-thread-card]")).not.toBeNull();
    expect(document.body.innerHTML).not.toBe(before);

    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
    expect(toast()).toBeNull();

    rowEl("chat:c0").insertAdjacentHTML("beforebegin", rowHtml({ key: "chat:later" }));
    await flushObservers();
    expect(document.querySelector("[data-cub-thread]")).toBeNull();
  });

  it("also restores the DOM when it replaced Claude's own search bar", () => {
    mountSidebar({ ...read([{ key: "chat:c1", status: "running" }, ...ten.slice(2, 4)]), claudeSearchBar: true });
    layOutSearchBar();
    const before = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: true });
    rowEl("chat:c1").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    document.querySelector<HTMLButtonElement>(".cub-thread-sort-btn")!.click();
    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
  });

  it("round-trips on → off → on without leftovers", () => {
    mountSidebar({ ...read(ten), pinned: [{ key: "chat:p1" }], pinnedProjects: true });
    syncThreadSidebar({ threadSidebar: true });
    const styled = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: false });
    syncThreadSidebar({ threadSidebar: true });
    expect(document.body.innerHTML).toBe(styled);
    expect(document.querySelectorAll(`#${TOP_ROW_ID}`)).toHaveLength(1);
    expect(document.querySelectorAll(".cub-thread-group")).toHaveLength(1);
  });

  it("follows Claude's DOM: status changes and new rows apply before paint", async () => {
    mountSidebar(read(ten));
    syncThreadSidebar({ threadSidebar: true });

    rowEl("chat:c8").querySelector("[data-row]")!.insertAdjacentHTML(
      "beforeend",
      '<span data-row-decoration=""><span class="status-dot" data-kind="running"></span></span>',
    );
    await flushObservers();
    expect(placementOf("chat:c8")).toBe("live");

    // A chat you start arrives working; a row Claude merely loads stays settled.
    rowEl("chat:c0").insertAdjacentHTML("beforebegin", rowHtml({ key: "chat:fresh", status: "clay" }));
    rowEl("chat:c9").insertAdjacentHTML("afterend", rowHtml({ key: "chat:older" }));
    await flushObservers();
    expect(placementOf("chat:fresh")).toBe("live");
    expect(placementOf("chat:older")).toBe("settled");
  });

  it("stops (without stripping) once a newer content-script instance takes over", async () => {
    let active = true;
    initThreadSidebar(() => active);
    mountSidebar(read(ten));
    syncThreadSidebar({ threadSidebar: true });

    active = false;
    rowEl("chat:c0").insertAdjacentHTML("beforebegin", rowHtml({ key: "chat:after" }));
    await flushObservers();
    expect(rowEl("chat:after").hasAttribute("data-cub-thread")).toBe(false);
    expect(placementOf("chat:c0")).toBe("settled");
  });

  it("is a no-op when the page has no sidebar", () => {
    document.body.innerHTML = "<main></main>";
    syncThreadSidebar({ threadSidebar: true });
    applyThreadSidebar();
    expect(document.body.innerHTML).toBe("<main></main>");
  });

  const codeSessions = Array.from({ length: 6 }, (_, i) => ({ key: `code:session_0${i}abcdefgh` }));
  const codeSpec = (codeMode: boolean): SidebarSpec => ({
    ...read(ten.slice(0, 4)),
    pinned: [{ key: "chat:p1" }],
    codeMode,
    codeGroups: [
      { label: ["label:code-day-1", "Yesterday"], rows: [{ key: codeSessions[0].key, status: "running" }, codeSessions[1]] },
      { label: ["label:code-day-2", "Oct 29"], rows: codeSessions.slice(2) },
    ],
  });

  it("works on the Code session list while Code mode shows it, not the hidden chat list", () => {
    history.replaceState(null, "", "/code");
    const { column } = mountSidebar(codeSpec(true));
    const chatRecents = document.querySelector('[data-kind="cowork"] [data-testid="sidebar-recents"]')!;
    const chatBefore = chatRecents.outerHTML;
    syncThreadSidebar({ threadSidebar: true });

    expect(column.getAttribute("data-cub-threads")).toBe("on");
    expect(placementOf(codeSessions[0].key)).toBe("live");
    expect(isCard(codeSessions[0].key)).toBe(true);
    expect(placementOf(codeSessions[1].key)).toBe("settled");
    // Only the first date heading stays, as "Threads".
    expect(placementOf("label:code-day-1")).toBe("label");
    expect(placementOf("label:code-day-2")).toBe("label-hidden");
    expect(groupHeader("older")?.parentElement?.id).toBe("code-recents");
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("5");
    // The hidden chat list and its pinned rows are left alone.
    expect(chatRecents.outerHTML).toBe(chatBefore);
    expect(rowEl("chat:p1").hasAttribute("data-cub-thread")).toBe(false);
    expect(document.querySelector('[data-kind="cowork"]')!.hasAttribute("data-cub-thread-flat")).toBe(false);

    // New starts a Code session, through Claude's own New row.
    const newLink = document.querySelector<HTMLAnchorElement>('a[href="/code"]')!;
    expect(newLink.hasAttribute("data-cub-thread-hidden")).toBe(true);
    const newClicks = vi.fn((event: Event) => event.preventDefault());
    newLink.addEventListener("click", newClicks);
    document.querySelector<HTMLButtonElement>(`#${TOP_ROW_ID} .cub-thread-new`)!.click();
    expect(newClicks).toHaveBeenCalledTimes(1);
  });

  it("follows a switch between the chat and Code lists", async () => {
    const before = (mountSidebar(codeSpec(false)), document.body.innerHTML);
    syncThreadSidebar({ threadSidebar: true });
    expect(placementOf("chat:p1")).toBe("pinned");
    expect(rowEl(codeSessions[0].key).hasAttribute("data-cub-thread")).toBe(false);

    // Claude flips the mode wrapper's attributes, nothing else.
    const byMode = document.querySelector<HTMLElement>(".dframe-recents-by-mode")!;
    document.querySelector<HTMLElement>('[data-kind="cowork"]')!.setAttribute("style", "display: none !important;");
    document.querySelector<HTMLElement>('[data-kind="code"]')!.setAttribute("style", "display: contents");
    byMode.setAttribute("data-mode", "code");
    await flushObservers();
    expect(placementOf(codeSessions[0].key)).toBe("live");
    expect(groupHeader("older")?.parentElement?.id).toBe("code-recents");
    expect(document.querySelectorAll(".cub-thread-group")).toHaveLength(1);

    syncThreadSidebar({ threadSidebar: false });
    byMode.setAttribute("data-mode", "cowork");
    document.querySelector<HTMLElement>('[data-kind="cowork"]')!.setAttribute("style", "display: contents");
    document.querySelector<HTMLElement>('[data-kind="code"]')!.setAttribute("style", "display: none !important;");
    expect(document.body.innerHTML).toBe(before);
  });
});

describe("shared state", () => {
  const local: Record<string, unknown> = {};
  // Like chrome.storage, values are copied in and out, never shared by reference.
  const area = (store: Record<string, unknown>) => ({
    get: async (key: string) => (key in store ? { [key]: structuredClone(store[key]) } : {}),
    set: async (items: Record<string, unknown>) => Object.assign(store, structuredClone(items)),
    remove: async (keys: string | string[]) => {
      for (const key of [keys].flat()) delete store[key];
    },
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  // Writes of the activity marks (places share the same storage area).
  const spyActivityWrites = () => {
    const write = vi.spyOn(chrome.storage.local, "set");
    return () => write.mock.calls.filter(([items]) => STORAGE_KEYS.threadActivity in (items as object)).length;
  };

  beforeEach(() => {
    for (const key of Object.keys(local)) delete local[key];
    const storage = {
      local: area(local),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    };
    // The worker: the one writer of the shared state, as background.ts sets it up.
    const writer = createThreadStoreWriter({
      local: storage.local as unknown as chrome.storage.StorageArea,
      viewEnabled: async () => true,
    });
    const sendMessage = vi.fn((message: unknown, respond?: (response: unknown) => void) => {
      void handleThreadStoreMessage(writer, message)?.then((response) => respond?.(response));
    });
    vi.stubGlobal("chrome", { runtime: { id: "test", sendMessage, lastError: undefined }, storage });
  });

  it("shares the done mark across tabs and reloads through local storage", async () => {
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    stopWorking("chat:w");
    await flushObservers();
    await settle();
    const stored = local[STORAGE_KEYS.threadActivity] as Record<string, { doneAt?: number }>;
    expect(typeof stored["chat:w"]?.doneAt).toBe("number");

    // A reload (a fresh content script) reads it back.
    resetThreadSidebarForTests();
    local[STORAGE_KEYS.threadActivity] = stored;
    local[STORAGE_KEYS.threadPlaces] = { since: Date.now() - 60_000, open: {}, settled: {}, seeded: ["chat"] };
    mountSidebar(read([{ key: "chat:w" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");
  });

  it("keeps a thread's stored working time when the page loads with it working", async () => {
    const since = Date.now() - 5 * 60_000;
    const done = { doneAt: Date.now() - 60_000 };
    local[STORAGE_KEYS.threadActivity] = { "chat:w": { workingSince: since }, "chat:x": done };
    mountSidebar(read([{ key: "chat:w", status: "running" }, { key: "chat:x" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(local[STORAGE_KEYS.threadActivity]).toEqual({ "chat:w": { workingSince: since }, "chat:x": done });
    expect(whenOf("chat:w")).toBe("Working 5m");
  });

  it("picks up a done mark another tab recorded", async () => {
    const mark = { workingSince: Date.now() - 60_000 };
    local[STORAGE_KEYS.threadActivity] = { "chat:w": mark };
    mountSidebar(read([{ key: "chat:w" }]));
    syncThreadSidebar({ threadSidebar: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");
    // Shown here, but the shared mark stays the other tab's to finish.
    expect(local[STORAGE_KEYS.threadActivity]).toEqual({ "chat:w": mark });
  });

  it("doesn't bounce the waiting mark between a working and a waiting sidebar", async () => {
    // Tab A's sidebar shows the thread waiting on the user; this one shows it working.
    const since = Date.now() - 60_000;
    local[STORAGE_KEYS.threadActivity] = { "chat:w": { workingSince: since, awaitingSince: since + 1_000 } };
    mountSidebar(read([{ key: "chat:w", status: "running" }]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    const writes = spyActivityWrites();
    const onChanged = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0][0];

    // A keeps re-publishing its waiting mark; B, seeing nothing new, stays quiet.
    for (let i = 0; i < 3; i++) {
      const entry = { workingSince: since, awaitingSince: since + 2_000 + i };
      onChanged({ [STORAGE_KEYS.threadActivity]: { newValue: { "chat:w": entry } } }, "local");
    }
    await settle();
    expect(writes()).toBe(0);
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("working");

    // Once B sees it waiting too, the shared mark already says so: nothing to write.
    rowEl("chat:w").querySelector(".status-dot")!.setAttribute("data-kind", "awaiting");
    applyThreadSidebar();
    expect(writes()).toBe(0);
    // B's own change still goes out: it sees the thread finish.
    stopWorking("chat:w");
    applyThreadSidebar();
    await settle();
    expect(writes()).toBe(1);
    expect(typeof (local[STORAGE_KEYS.threadActivity] as Record<string, { doneAt?: number }>)["chat:w"]?.doneAt).toBe("number");
  });

  it("keeps another tab's marks it hasn't caught up with when it writes its own", async () => {
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    // Another tab records a mark; its storage event hasn't reached this tab yet.
    const other = { workingSince: Date.now() - 5_000 };
    local[STORAGE_KEYS.threadActivity] = { ...(local[STORAGE_KEYS.threadActivity] as object), "chat:x": other };

    stopWorking("chat:w");
    applyThreadSidebar();
    await settle();
    const stored = local[STORAGE_KEYS.threadActivity] as Record<string, { doneAt?: number; workingSince?: number }>;
    expect(stored["chat:x"]).toEqual(other);
    expect(typeof stored["chat:w"]?.doneAt).toBe("number");
  });

  it("retries a mark whose write failed", async () => {
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    const set = chrome.storage.local.set;
    let fail = true;
    vi.spyOn(chrome.storage.local, "set").mockImplementation(async (items: Record<string, unknown>) => {
      if (fail && STORAGE_KEYS.threadActivity in items) {
        fail = false;
        throw new Error("QUOTA_BYTES quota exceeded");
      }
      return set(items);
    });
    stopWorking("chat:w");
    applyThreadSidebar();
    await settle();
    expect((local[STORAGE_KEYS.threadActivity] as Record<string, object>)["chat:w"]).not.toHaveProperty("doneAt");

    applyThreadSidebar();
    await settle();
    expect(typeof (local[STORAGE_KEYS.threadActivity] as Record<string, { doneAt?: number }>)["chat:w"]?.doneAt).toBe(
      "number",
    );
  });

  it("doesn't trade working and done marks with a tab whose sidebar disagrees", async () => {
    // Tab A's sidebar shows the thread working; this one (tab B) shows it idle.
    const mark = { workingSince: Date.now() - 60_000 };
    local[STORAGE_KEYS.threadActivity] = { "chat:w": mark };
    mountSidebar(read([{ key: "chat:w" }]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    const writes = spyActivityWrites();
    const onChanged = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0][0];

    // A re-publishes its mark (as it would after any write of B's); B must not answer.
    for (let i = 0; i < 3; i++) {
      onChanged({ [STORAGE_KEYS.threadActivity]: { newValue: { "chat:w": { ...mark } } } }, "local");
    }
    await settle();
    expect(writes()).toBe(0);
    expect(local[STORAGE_KEYS.threadActivity]).toEqual({ "chat:w": mark });
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");
  });

  it("starts with the latest 3 threads open and the rest settled, and forgets it all when turned off", async () => {
    mountSidebar(read(ten.slice(0, 6)));
    const before = Date.now();
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    const stored = local[STORAGE_KEYS.threadPlaces] as { since: number; open: Record<string, number>; seeded: string[] };
    expect(stored.since).toBeGreaterThanOrEqual(before);
    expect(Object.keys(stored.open).sort()).toEqual(["chat:c0", "chat:c1", "chat:c2"]);
    expect(stored.seeded).toEqual(["chat"]);
    expect(["chat:c0", "chat:c1", "chat:c2"].map(placementOf)).toEqual(["open", "open", "open"]);
    expect(placementOf("chat:c3")).toBe("settled");
    expect(rowEl("chat:c0").hasAttribute("data-cub-thread-status")).toBe(false);

    // Settled again by hand, they stay settled: seeding happens once.
    rowEl("chat:c0").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    await settle();
    applyThreadSidebar();
    expect(placementOf("chat:c0")).toBe("settled");

    stopWorking("chat:c1");
    rowEl("chat:c1").querySelector("[data-row]")!.insertAdjacentHTML(
      "beforeend",
      '<span data-row-decoration=""><span class="status-dot" data-kind="running"></span></span>',
    );
    applyThreadSidebar();
    await settle();
    expect(local).toHaveProperty(STORAGE_KEYS.threadActivity);

    syncThreadSidebar({ threadSidebar: false });
    await settle();
    expect(local).not.toHaveProperty(STORAGE_KEYS.threadPlaces);
    expect(local).not.toHaveProperty(STORAGE_KEYS.threadActivity);

    // On again: the latest 3 again (c1 is still working).
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(["chat:c0", "chat:c1", "chat:c2", "chat:c3"].map(placementOf)).toEqual(["open", "live", "open", "settled"]);
  });

  it("opens the latest 3 Code sessions the first time the Code list shows", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: {}, settled: {}, seeded: ["chat"] };
    const sessions = Array.from({ length: 5 }, (_, i) => ({ key: `code:session_0${i}abcdefgh` }));
    mountSidebar({ ...read(ten.slice(0, 4)), codeMode: true, codeGroups: [{ label: ["label:code-day-1", "Today"], rows: sessions }] });
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(sessions.map(({ key }) => placementOf(key))).toEqual(["open", "open", "open", "settled", "settled"]);
    expect((local[STORAGE_KEYS.threadPlaces] as { seeded: string[] }).seeded).toEqual(["chat", "code"]);
    // The chat list was already in use: nothing of it opened.
    expect(ten.slice(0, 4).every(({ key }) => !(local[STORAGE_KEYS.threadPlaces] as { open: object }).open.hasOwnProperty(key))).toBe(true);
  });

  it("doesn't seed a chat list the view was already running on", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: {}, settled: {} };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(ten.slice(0, 6).every(({ key }) => placementOf(key) === "settled")).toBe(true);
  });

  it("waits for Claude to load a list before seeding it", async () => {
    mountSidebar(read([]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect((local[STORAGE_KEYS.threadPlaces] as { seeded?: string[] }).seeded ?? []).toEqual([]);

    document.querySelector('[data-testid="sidebar-recents"] .contents')!.innerHTML = ten.slice(0, 4).map(rowHtml).join("");
    await flushObservers();
    await settle();
    expect(["chat:c0", "chat:c1", "chat:c2", "chat:c3"].map(placementOf)).toEqual(["open", "open", "open", "settled"]);
  });

  it("keeps a thread Claude marked a card after the mark goes, as on a reload", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: {}, settled: {}, seeded: ["chat"] };
    mountSidebar({
      groups: [
        { label: ["label:unread-unread", "Unread"], rows: [{ key: "chat:u1" }] },
        { label: ["label:unread-read", "Read"], rows: [{ key: "chat:r1", status: "ready" }, ...ten.slice(0, 3)] },
      ],
    });
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(placementOf("chat:u1")).toBe("live");
    expect(placementOf("chat:r1")).toBe("live");

    // After a reload Claude no longer shows either mark.
    resetThreadSidebarForTests();
    mountSidebar(read([{ key: "chat:u1" }, { key: "chat:r1" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(placementOf("chat:u1")).toBe("open");
    expect(placementOf("chat:r1")).toBe("open");
    expect(placementOf("chat:c0")).toBe("settled");
  });

  it("clears a mark left by a closed tab once you open the thread", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    // Working when the browser closed; the tab that saw it is gone.
    local[STORAGE_KEYS.threadActivity] = { "chat:w": { workingSince: start - 60 * 60_000 } };
    local[STORAGE_KEYS.threadPlaces] = { since: start - 2 * 60 * 60_000, open: {}, settled: {}, seeded: ["chat"] };
    mountSidebar(read([{ key: "chat:w" }, ...ten.slice(0, 2)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");

    vi.setSystemTime(start + 10_000);
    history.replaceState(null, "", "/chat/w");
    applyThreadSidebar();
    await settle();
    expect(local[STORAGE_KEYS.threadActivity]).toEqual({});
    history.replaceState(null, "", "/new");
    applyThreadSidebar();
    expect(rowEl("chat:w").hasAttribute("data-cub-thread-status")).toBe(false);
    expect(placementOf("chat:w")).toBe("open");
    vi.useRealTimers();
  });

  it("keeps open and hand-settled threads in local storage, ids and times only", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000, "<bad>": since + 1 }, settled: {} };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(placementOf("chat:c4")).toBe("open");
    expect(placementOf("chat:c0")).toBe("settled");

    rowEl("chat:c4").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    expect(placementOf("chat:c4")).toBe("settled");
    await settle();
    const stored = local[STORAGE_KEYS.threadPlaces] as Record<string, Record<string, number> | number>;
    expect(stored.since).toBe(since);
    expect(stored.open).toEqual({});
    expect(Object.keys(stored.settled)).toEqual(["chat:c4"]);
    expect(Object.values(stored.settled).every((value) => typeof value === "number")).toBe(true);
  });

  it("keeps a thread another tab settled when this tab saves before adopting it", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000, "chat:c5": since + 2_000 }, settled: {} };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    // Another tab settles c5; this tab hasn't seen that write yet.
    const otherSettle = Date.now();
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000 }, settled: { "chat:c5": otherSettle } };

    rowEl("chat:c4").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    await settle();
    const stored = local[STORAGE_KEYS.threadPlaces] as { open: Record<string, number>; settled: Record<string, number> };
    expect(stored.open).toEqual({});
    expect(Object.keys(stored.settled).sort()).toEqual(["chat:c4", "chat:c5"]);
    expect(stored.settled["chat:c5"]).toBe(otherSettle);
  });

  it("retries a settle whose write failed instead of dropping it", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000 }, settled: {} };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));

    rowEl("chat:c4").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    await settle();
    expect(placementOf("chat:c4")).toBe("settled");
    expect((local[STORAGE_KEYS.threadPlaces] as { settled: object }).settled).toEqual({});

    applyThreadSidebar();
    await settle();
    expect(Object.keys((local[STORAGE_KEYS.threadPlaces] as { settled: object }).settled)).toEqual(["chat:c4"]);
  });

  it("keeps an unconfirmed settle when another tab's update arrives before the retry", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000 }, settled: {} };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("QUOTA_BYTES quota exceeded"));
    rowEl("chat:c4").querySelector<HTMLButtonElement>(".cub-thread-settle")!.click();
    await settle();

    // Another tab opens c5 and its write lands here before the retry.
    const otherOpen = Date.now();
    const update = { since, open: { "chat:c4": since + 1_000, "chat:c5": otherOpen }, settled: {} };
    local[STORAGE_KEYS.threadPlaces] = update;
    const onChanged = vi.mocked(chrome.storage.onChanged.addListener).mock.calls[0][0];
    onChanged({ [STORAGE_KEYS.threadPlaces]: { newValue: structuredClone(update) } }, "local");
    await settle();

    expect(placementOf("chat:c4")).toBe("settled");
    expect(placementOf("chat:c5")).toBe("open");
    const stored = local[STORAGE_KEYS.threadPlaces] as { open: Record<string, number>; settled: Record<string, number> };
    expect(Object.keys(stored.settled)).toEqual(["chat:c4"]);
    expect(stored.open).toEqual({ "chat:c5": otherOpen });
  });

  it("lets a done mark expire in a tab that stays open", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    local[STORAGE_KEYS.threadActivity] = { "chat:w": { workingSince: start - 60_000 } };
    mountSidebar(read([{ key: "chat:w" }]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(rowEl("chat:w").getAttribute("data-cub-thread-status")).toBe("done");

    // Past the 12-hour lifetime of the working mark that implied it.
    vi.setSystemTime(start + 13 * 60 * 60_000);
    applyThreadSidebar();
    expect(rowEl("chat:w").hasAttribute("data-cub-thread-status")).toBe(false);
    vi.useRealTimers();
  });

  it("places rows even when the stored places can't be read", async () => {
    vi.spyOn(chrome.storage.local, "get").mockRejectedValue(new Error("read failed"));
    mountSidebar(read([{ key: "chat:w", status: "running" }, ...ten.slice(0, 3)]));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(placementOf("chat:c0")).toBe("settled");
    expect(placementOf("chat:w")).toBe("live");
  });

  it("settles an open thread that's been quiet past the auto-settle setting, without writing it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOON });
    const key = (n: number) => `chat:${uuid(n)}`;
    const since = NOON - 10 * DAY;
    const open = {
      [key(0)]: NOON - 2 * DAY,
      [key(1)]: NOON - 2 * HOUR,
      [key(2)]: NOON - 4 * DAY,
      [key(3)]: NOON - 4 * DAY,
      [key(4)]: NOON - 4 * DAY,
    };
    local[STORAGE_KEYS.threadPlaces] = { since, open, settled: {}, seeded: ["chat"] };
    mountSidebar(read([0, 1, 2, 3, 4, 5].map((n) => (n === 3 ? { key: key(n), status: "running" } : { key: key(n) }))));
    // uuid(4) changed in Claude's list an hour ago.
    postTimes([{ id: uuid(4), updatedAt: NOON - HOUR }]);
    const places = () => [0, 1, 2, 3, 4].map((n) => placementOf(key(n)));

    // Default: a day.
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    expect(places()).toEqual(["settled", "open", "settled", "live", "open"]);
    expect(groupHeader("older")!.querySelector(".cub-thread-group-count")!.textContent).toBe("3");

    syncThreadSidebar({ threadSidebar: true, threadAutoSettle: "3d" });
    expect(places()).toEqual(["open", "open", "settled", "live", "open"]);

    syncThreadSidebar({ threadSidebar: true, threadAutoSettle: "off" });
    expect(places()).toEqual(["open", "open", "open", "live", "open"]);

    // The thread you're on never settles this way.
    syncThreadSidebar({ threadSidebar: true, threadAutoSettle: "1d" });
    history.replaceState(null, "", `/chat/${uuid(2)}`);
    groupHeader("older")!.click();
    expect(placementOf(key(2))).toBe("open");

    // New activity opens it again, and nothing was written: it was placement only.
    postTimes([{ id: uuid(0), updatedAt: NOON - 10 * 60_000 }]);
    expect(placementOf(key(0))).toBe("open");
    await settle();
    expect((local[STORAGE_KEYS.threadPlaces] as { open: Record<string, number> }).open).toEqual(open);
    vi.useRealTimers();
  });

  it("undoes a settle through the shared places, newer than the settle", async () => {
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: { "chat:c4": since + 1_000 }, settled: {}, seeded: ["chat"] };
    mountSidebar(read(ten.slice(0, 6)));
    syncThreadSidebar({ threadSidebar: true });
    await settle();

    settleButton("chat:c4").click();
    await settle();
    const settledAt = (local[STORAGE_KEYS.threadPlaces] as { settled: Record<string, number> }).settled["chat:c4"];
    expect(typeof settledAt).toBe("number");

    toast()!.querySelector<HTMLButtonElement>(".cub-thread-toast-undo")!.click();
    expect(placementOf("chat:c4")).toBe("open");
    await settle();
    const stored = local[STORAGE_KEYS.threadPlaces] as { open: Record<string, number>; settled: Record<string, number> };
    expect(stored.settled).toEqual({});
    expect(stored.open["chat:c4"]).toBeGreaterThan(settledAt);
  });

  it("opens threads that changed since, even on another device while the tab was shut", async () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const since = Date.now() - 60 * 60_000;
    local[STORAGE_KEYS.threadPlaces] = { since, open: {}, settled: { [`chat:${uuid(2)}`]: since + 30 * 60_000 } };
    mountSidebar(read([0, 1, 2].map((n) => ({ key: `chat:${uuid(n)}` }))));
    syncThreadSidebar({ threadSidebar: true });
    await settle();
    postTimes([
      { id: uuid(0), updatedAt: since + 10 * 60_000 },
      { id: uuid(1), updatedAt: since - 10 * 60_000 },
      // Settled by hand after its last change: stays settled.
      { id: uuid(2), updatedAt: since + 20 * 60_000 },
    ]);
    expect(placementOf(`chat:${uuid(0)}`)).toBe("open");
    expect(placementOf(`chat:${uuid(1)}`)).toBe("settled");
    expect(placementOf(`chat:${uuid(2)}`)).toBe("settled");
  });
});

// claude.ai's sidebar as served in Dec 2026 ("hub" layout): the nav rows sit
// straight in the scroll column, each list item is the row itself (with its
// state in data-state), the Pinned heading is a keyed row, and Code projects
// are keyed "epitaxy-project:".
describe("thread sidebar DOM, Dec 2026 layout", () => {
  const hubRow = (key: string, state?: string): string => `
    <li ${state ? `data-state="${state}" ` : ""}data-row-key="${key}" data-row="" class="sb-row relative">
      <b class="sb-dot"${state ? ' data-tip="x"' : ""}></b>
      <a href="/chat/${idOf(key)}" data-row-main-button="true"><span dir="auto">Title ${idOf(key)}</span></a>
      <button type="button" data-action="row" data-row-action="" aria-label="More options"></button>
    </li>`;
  const hubProject = (key: string, name: string): string => `
    <li data-box="box:${key}" data-row-key="${key}" data-group-label="${name}" class="relative">
      <ul role="none"><li data-row="" data-heads="${key}" class="sb-row">
        <span data-cds="Icon"></span>
        <a href="/project/${idOf(key)}" data-row-main-button="true"><span dir="auto">${name}</span></a>
      </li></ul>
    </li>`;
  const navItem = (name: string, label: string): string => `
    <div data-nav-item="${name}" data-row="" class="sb-row"><span data-cds="Icon"></span><a href="/${name}" data-row-main-button=""><span>${label}</span></a></div>`;

  const mountHub = (rows: string[]): HTMLElement => {
    document.body.innerHTML = `
      <aside aria-label="Sidebar"><div data-testid="sidebar">
        <nav aria-label="Navigation" id="hub-nav">
          <a href="/new" data-action="new" data-row="" data-row-main-button="" aria-keyshortcuts="Meta+Shift+o">New</a>
          ${navItem("projects", "Projects")}
          ${navItem("design", "Design")}
          <button data-nav-item="more" data-row="" data-row-main-button="" aria-label="More navigation items" type="button"><span data-cds="Icon"></span><span>More</span></button>
          <span style="display: contents"><div id="todays-list"><div data-testid="nav-pin-rows"><div></div></div></div></span>
          <div data-lists="true" data-kind="cowork" id="hub-lists">
            <section data-testid="sidebar-pinned" style="display: contents">
              <div data-row-key="label:pinned" data-sidebar-group-label=""><h3><button data-group-toggle=""><span data-group-name="true">Pinned</span></button></h3></div>
              <div data-box="lead"><div data-row-key="section:home-projects"><div data-testid="sidebar-projects"><ul data-pinned-rows="true">
                ${hubProject("epitaxy-project:code1", "Calc D")}
                ${hubProject("project:p1", "English")}
              </ul></div></div></div>
              <ul data-pinned-rows="">${hubRow("chat:pin")}</ul>
            </section>
            <div data-testid="sidebar-recents">
              <section data-section="unread-read">
                <div data-row-key="label:unread-read" data-sidebar-group-label=""><h3><button data-group-toggle=""><span data-group-name="true">Read</span></button></h3></div>
                <ul>${rows.join("")}</ul>
              </section>
            </div>
          </div>
        </nav>
      </div></aside>`;
    return document.getElementById("hub-nav")!;
  };

  it("reads the live state from the row's data-state, not from our own status line", () => {
    mountHub([]);
    const row = document.createElement("li");
    row.setAttribute("data-row", "");
    row.setAttribute("data-state", "awaiting");
    expect(readRowStatus(row)).toBe("awaiting");
    row.setAttribute("data-state", "running");
    expect(readRowStatus(row)).toBe("working");
    row.setAttribute("data-state", "ready");
    expect(readRowStatus(row)).toBe("done");
    row.removeAttribute("data-state");
    row.innerHTML = '<a data-row-main-button=""><span class="cub-thread-meta"><span class="cub-thread-when" data-state="awaiting"></span></span></a>';
    expect(readRowStatus(row)).toBeNull();
  });

  it("cards live rows, keeps the Pinned heading and shows Code projects as pinned", () => {
    mountHub([hubRow("chat:ask", "awaiting"), hubRow("chat:run", "running"), hubRow("chat:idle")]);
    syncThreadSidebar({ threadSidebar: true });

    expect(placementOf("chat:ask")).toBe("live");
    expect(placementOf("chat:run")).toBe("live");
    // The row is its own box: the card and status line are on it.
    expect(rowEl("chat:ask").hasAttribute("data-cub-thread-card")).toBe(true);
    expect(whenOf("chat:ask")).toMatch(/^Waiting/);
    expect(orderOf("chat:ask")).toBeLessThan(orderOf("chat:run"));

    const pinnedLabel = rowEl("label:pinned");
    expect(pinnedLabel.hasAttribute("data-cub-thread")).toBe(false);
    expect(pinnedLabel.hasAttribute("data-cub-thread-off")).toBe(false);
    for (const key of ["epitaxy-project:code1", "project:p1"]) {
      const head = rowEl(key).querySelector('ul[role="none"]')!;
      expect(head.getAttribute("data-cub-thread")).toBe("pinned");
      expect(rowEl(key).hasAttribute("data-cub-thread-off")).toBe(false);
    }
    expect(placementOf("chat:pin")).toBe("pinned");
  });

  it("makes a strip of the nav rows in the scroll column, giving everything else its own line", () => {
    const nav = mountHub([hubRow("chat:a")]);
    const before = document.body.innerHTML;
    syncThreadSidebar({ threadSidebar: true });

    expect(nav.getAttribute("data-cub-thread-nav")).toBe("strip");
    const tips = [...nav.querySelectorAll("[data-cub-thread-tip]")].map((el) => el.getAttribute("data-cub-thread-tip"));
    expect(tips).toEqual(["Projects", "Design", "More"]);
    // The old container is no longer the strip; the lists and the wrapper's
    // contents each take a line.
    expect(document.querySelector('[data-testid="nav-pin-rows"]')!.hasAttribute("data-cub-thread-nav")).toBe(false);
    expect(document.getElementById("hub-lists")!.hasAttribute("data-cub-thread-line")).toBe(true);
    expect(document.getElementById("todays-list")!.hasAttribute("data-cub-thread-line")).toBe(true);
    expect(document.getElementById(TOP_ROW_ID)!.hasAttribute("data-cub-thread-line")).toBe(true);

    syncThreadSidebar({ threadSidebar: false });
    expect(document.body.innerHTML).toBe(before);
  });
});
