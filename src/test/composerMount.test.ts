import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pickControlSize,
  findComposer,
  findComposerControls,
  findComposerInsertionPoint,
  findCoworkControlsAnchor,
  findChinSlot,
  findDesignSlot,
  findLargestGap,
  findToolbarSlot,
  measureCardActionStrip,
  findDisclaimerMount,
  findNewChatActions,
  findNewChatComposerCard,
  findNewChatComposerSurface,
  findNewChatInsertionPoint,
  FIT_LEVEL_HIDDEN,
  pickFitLevel,
} from "../content/composerMount";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("folding the bar to fit the composer row", () => {
  // Widths per level: full, meter as number, no clipboard, no context wheel.
  const widths = [260, 120, 84, 40];
  const widthAt = (level: number) => widths[level];

  it("keeps everything when it fits", () => {
    expect(pickFitLevel(400, widthAt)).toBe(0);
    expect(pickFitLevel(260, widthAt)).toBe(0);
  });

  it("drops the meter first, then the clipboard, then the context wheel", () => {
    expect(pickFitLevel(259, widthAt)).toBe(1);
    expect(pickFitLevel(100, widthAt)).toBe(2);
    expect(pickFitLevel(60, widthAt)).toBe(3);
  });

  it("hides the bar when not even the percentage fits", () => {
    expect(pickFitLevel(39, widthAt)).toBe(FIT_LEVEL_HIDDEN);
    expect(pickFitLevel(-10, widthAt)).toBe(FIT_LEVEL_HIDDEN);
  });

  it("measures levels in order and stops at the first that fits", () => {
    const measured: number[] = [];
    pickFitLevel(100, (level) => {
      measured.push(level);
      return widths[level];
    });
    expect(measured).toEqual([0, 1, 2]);
  });
});

describe("composer mounting", () => {
  it("targets the disclaimer row and leaves the outer flex container as the mount", () => {
    document.body.innerHTML = `
      <div class="flex min-w-0 items-center text-muted flex-1" data-testid="disclaimer-mount">
        <div role="note" data-disclaimer="true" class="text-muted [&amp;_a]:text-inherit text-left @[24rem]:ps-md">
          <a href="https://support.anthropic.com/en/articles/8525154-claude-is-providing-incorrect-or-misleading-responses-what-s-going-on">
            Claude is AI and can make mistakes.
          </a>
        </div>
      </div>
    `;

    expect(findDisclaimerMount()).toBe(document.querySelector('[data-testid="disclaimer-mount"]'));
  });

  describe("chin slot", () => {
    it("descends single-child wrappers to the controls row", () => {
      document.body.innerHTML = `
        <div data-cds="ChatComposer" data-testid="composer">
          <div data-cds="ChatComposerChin"><div><div>
            <div data-testid="row"><div><button>+</button></div><div class="ms-auto"><button>Sonnet</button></div></div>
          </div></div></div>
        </div>
      `;

      expect(findChinSlot()).toEqual({
        composer: document.querySelector('[data-testid="composer"]'),
        row: document.querySelector('[data-testid="row"]'),
      });
    });

    it("returns null without a chin inside a composer", () => {
      document.body.innerHTML = `<div data-cds="ChatComposerChin"><button>+</button></div>`;
      expect(findChinSlot()).toBeNull();
    });

    it("treats the newer /new composer's toolbar row as the chin", () => {
      // Oct 2026 /new: a fieldset card with no ChatComposer / Chin markers; +
      // and the model picker share one toolbar row under the editor.
      document.body.innerHTML = `
        <fieldset data-testid="composer">
          <div>
            <div><div data-cds="Editor" data-testid="chat-input" role="textbox" contenteditable="true"></div></div>
            <div data-testid="row">
              <div><div><button data-testid="chat-input-attach">+</button></div></div>
              <div>
                <div class="grow"></div>
                <div><button data-cds="ModelSelector" data-testid="model-selector-dropdown">Opus 5.5</button></div>
                <button data-testid="chat-input-send">Send</button>
              </div>
            </div>
          </div>
        </fieldset>
      `;

      expect(findChinSlot()).toBeNull();
      expect(findToolbarSlot()).toEqual({
        composer: document.querySelector('[data-testid="composer"]'),
        row: document.querySelector('[data-testid="row"]'),
      });
    });

    it("finds no toolbar slot without both + and the model picker", () => {
      document.body.innerHTML = `
        <fieldset>
          <div data-testid="chat-input" role="textbox"></div>
          <div><button data-testid="chat-input-attach">+</button></div>
        </fieldset>
      `;
      expect(findToolbarSlot()).toBeNull();
    });

    it("uses Claude Design's chip row as the slot on /design", () => {
      document.body.innerHTML = `
        <div data-testid="card">
          <div><div data-testid="home-composer-input" role="textbox"></div></div>
          <div class="om-chip-row">
            <div data-testid="row">
              <div><button>+</button></div>
              <div><button>Design system</button></div>
              <div><div class="contents"><button data-cds="ModelSelector">Opus 5.5</button></div></div>
            </div>
          </div>
          <button data-testid="home-composer-send">Send</button>
        </div>
      `;

      expect(findDesignSlot()).toEqual({
        composer: document.querySelector('[data-testid="card"]'),
        row: document.querySelector('[data-testid="row"]'),
      });
    });

    it("finds no design slot outside Claude Design's composer", () => {
      document.body.innerHTML = `<div><button data-cds="ModelSelector">Opus 5.5</button><button>+</button></div>`;
      expect(findDesignSlot()).toBeNull();
    });

    it("finds the widest free stretch between controls", () => {
      // + and mic on the left, model + Auto (overlapping hidden toggle) on the right.
      const spans = [
        { left: 35, right: 59 },
        { left: 63, right: 104 },
        { left: 206, right: 342 },
        { left: 344, right: 392 },
        { left: 340, right: 400 },
      ];
      expect(findLargestGap(28, 401, spans)).toEqual({ left: 104, right: 206 });
    });

    it("measures the /new in-card action strip between + and dictate", () => {
      document.body.innerHTML = `
        <div data-cds="ChatComposer">
          <div data-testid="wrapper" style="padding-bottom: 34px">
            <div data-cds="ChatComposerEditor"></div>
          </div>
          <button data-testid="add">+</button>
          <button data-testid="dictate">mic</button>
          <div data-cds="ChatComposerChin"><button data-testid="project">Project</button></div>
        </div>
      `;
      const rects: Record<string, [number, number, number, number]> = {
        wrapper: [235, 431, 859, 518],
        add: [235, 486, 267, 518],
        dictate: [772, 486, 804, 518],
        project: [235, 534, 306, 558],
      };
      for (const [testId, [left, top, right, bottom]] of Object.entries(rects)) {
        const el = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
        vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
          left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}),
        } as DOMRect);
      }

      const composer = document.querySelector('[data-cds="ChatComposer"]') as HTMLElement;
      expect(measureCardActionStrip(composer)).toEqual({ top: 484, height: 34, gap: { left: 267, right: 772 } });
    });

    it("reports no strip when the editor wrapper reserves no bottom padding", () => {
      document.body.innerHTML = `
        <div data-cds="ChatComposer"><div><div data-cds="ChatComposerEditor"></div></div></div>
      `;
      expect(measureCardActionStrip(document.querySelector('[data-cds="ChatComposer"]') as HTMLElement)).toBeNull();
    });

    it("treats the row edges as gap bounds", () => {
      expect(findLargestGap(0, 500, [{ left: 0, right: 50 }])).toEqual({ left: 50, right: 500 });
      expect(findLargestGap(0, 100, [])).toEqual({ left: 0, right: 100 });
      expect(findLargestGap(0, 100, [{ left: 0, right: 100 }])).toBeNull();
    });
  });

  it("targets Claude's current composer toolbar row from the add-files button", () => {
    document.body.innerHTML = `
      <form>
        <div class="relative flex gap-2 w-full items-center" data-testid="current-toolbar">
          <div class="relative shrink-0 flex items-center gap-1">
            <button type="button" aria-label="Add files, connectors, and more"></button>
          </div>
          <div class="flex flex-row items-center min-w-0 gap-1"></div>
          <div class="grow"></div>
          <div class="flex items-center gap-2 min-w-0 transition-all duration-200 ease-out"></div>
          <button aria-label="Press and hold to record"></button>
          <button aria-label="Use voice mode"></button>
        </div>
      </form>
    `;

    const toolbar = document.querySelector<HTMLElement>('[data-testid="current-toolbar"]');

    expect(findComposerControls()).toBe(toolbar);
    expect(findComposer()).toBe(toolbar);
    expect(findComposerInsertionPoint(toolbar!)).toBe(toolbar!.children[1]);
  });

  it("keeps supporting Claude's previous composer toolbar row", () => {
    document.body.innerHTML = `
      <form>
        <div class="relative flex-1 flex items-center shrink min-w-0 gap-1" data-testid="legacy-toolbar">
          <div>
            <button type="button" aria-label="Add files, connectors, and more"></button>
          </div>
          <div></div>
        </div>
      </form>
    `;

    const toolbar = document.querySelector<HTMLElement>('[data-testid="legacy-toolbar"]');

    expect(findComposerControls()).toBe(toolbar);
    expect(findComposer()).toBe(toolbar);
  });

  it("falls back to the chat form when toolbar controls are unavailable", () => {
    document.body.innerHTML = `
      <form data-testid="chat-form">
        <div contenteditable="true" role="textbox"></div>
        <button type="submit" aria-label="Send message"></button>
      </form>
    `;

    expect(findComposer()).toBe(document.querySelector('[data-testid="chat-form"]'));
  });

  it("ignores conversation preferences forms", () => {
    document.body.innerHTML = `
      <form data-testid="preferences-form">
        <textarea id="conversation-preferences"></textarea>
        <button type="submit" aria-label="Send preferences"></button>
      </form>
    `;

    expect(findComposer()).toBeNull();
  });

  it("targets a row directly below the /new composer card", () => {
    document.body.innerHTML = `
      <div data-testid="composer-wrap">
        <div data-testid="composer-card">
          <div data-cds="ChatComposerEditor"></div>
          <div data-cds="ChatComposerActions" class="contents">
            <div class="absolute bottom-0 left-0"></div>
            <div class="contents"></div>
          </div>
          <div class="absolute bottom-0 right-0" data-testid="right-actions"></div>
        </div>
        <div data-testid="below-card"></div>
      </div>
    `;

    const card = document.querySelector<HTMLElement>('[data-testid="composer-card"]');
    expect(findNewChatActions()).toBe(
      document.querySelector('div[data-cds="ChatComposerActions"]'),
    );
    expect(findNewChatComposerCard()).toBe(card);

    const insertion = findNewChatInsertionPoint();
    expect(insertion?.parent).toBe(document.querySelector('[data-testid="composer-wrap"]'));
    expect(insertion?.anchor).toBe(document.querySelector('[data-testid="below-card"]'));
  });

  it("returns null for the /new slot when the actions wrapper is missing", () => {
    document.body.innerHTML = `<div><div class="absolute bottom-0 right-0"></div></div>`;

    expect(findNewChatActions()).toBeNull();
    expect(findNewChatComposerCard()).toBeNull();
    expect(findNewChatInsertionPoint()).toBeNull();
  });

  it("returns null for the /new slot when the parent has no composer editor", () => {
    document.body.innerHTML = `
      <div data-testid="not-a-card">
        <div data-cds="ChatComposerActions" class="contents"></div>
      </div>
    `;

    expect(findNewChatComposerCard()).toBeNull();
    expect(findNewChatInsertionPoint()).toBeNull();
  });

  // Live claude.ai/new shape: the bar must mount OUTSIDE the bordered surface
  // (below it), never inside it — inside placement stretches the composer.
  it("targets a row below the rounded composer surface, not inside it", () => {
    document.body.innerHTML = `
      <div data-testid="composer-stack" style="display: flex; flex-direction: column;">
        <div data-testid="composer-surface" class="bg-surface-3 rounded-composer">
          <div data-testid="composer-card" class="relative w-full">
            <div data-cds="ChatComposerEditor"></div>
            <div data-cds="ChatComposerActions" class="contents"></div>
          </div>
        </div>
        <div data-testid="chin-slot"></div>
      </div>
    `;

    expect(findNewChatComposerSurface()).toBe(document.querySelector('[data-testid="composer-surface"]'));
    const insertion = findNewChatInsertionPoint();
    expect(insertion?.parent).toBe(document.querySelector('[data-testid="composer-stack"]'));
    expect(insertion?.anchor).toBe(document.querySelector('[data-testid="chin-slot"]'));
  });

  describe("cowork chin-trail rows", () => {
    const coworkRow = (leftButtons: string) => `
      <div data-size="xs" class="flex min-h-control items-center justify-between" data-testid="chin-row">
        <div class="flex items-center self-start" data-testid="left-controls">
          <div>${leftButtons}</div>
        </div>
        <div class="ms-auto flex min-w-0 items-center gap-1" data-testid="right-group">
          <div class="group/chin-trail grid">
            <div>
              <div role="note" data-disclaimer="true" style="opacity: 0;">Claude is AI and can make mistakes.</div>
            </div>
          </div>
          <div data-testid="model-selector">Opus 5 High</div>
        </div>
      </div>
    `;

    it("keeps the regular disclaimer mount on cowork rows (same mount path as chats)", () => {
      document.body.innerHTML = coworkRow(`<button data-cds="Button" type="button">Skip</button>`);

      const disclaimer = document.querySelector('[data-disclaimer="true"]');
      expect(findDisclaimerMount()).toBe(disclaimer?.parentElement ?? null);
    });

    it("anchors to the left Skip controls group instead of the right disclaimer", () => {
      document.body.innerHTML = coworkRow(`<button data-cds="Button" type="button">Skip</button>`);

      expect(findCoworkControlsAnchor(findDisclaimerMount())).toBe(
        document.querySelector('[data-testid="left-controls"]'),
      );
    });

    it("anchors when an Approve button is present alongside Skip", () => {
      document.body.innerHTML = coworkRow(
        `<button data-cds="Button" type="button">Approve</button><button data-cds="Button" type="button">Skip</button>`,
      );

      expect(findCoworkControlsAnchor(findDisclaimerMount())).toBe(
        document.querySelector('[data-testid="left-controls"]'),
      );
    });

    it("returns null on regular chats with no Skip/Approve controls", () => {
      document.body.innerHTML = `
        <div class="flex min-w-0 items-center text-muted flex-1" data-testid="disclaimer-mount">
          <div role="note" data-disclaimer="true">Claude is AI and can make mistakes.</div>
        </div>
      `;

      expect(findCoworkControlsAnchor(findDisclaimerMount())).toBeNull();
    });

    it("returns null when the row has no Skip/Approve button", () => {
      document.body.innerHTML = coworkRow(`<button data-cds="Button" type="button">Stop</button>`);

      expect(findCoworkControlsAnchor(findDisclaimerMount())).toBeNull();
    });

    it("returns null when the control sits in the same container as the disclaimer", () => {
      document.body.innerHTML = `
        <div data-size="xs" class="flex min-h-control items-center justify-between">
          <div class="flex items-center self-start"></div>
          <div class="ms-auto flex min-w-0 items-center gap-1">
            <div class="group/chin-trail grid">
              <div>
                <div role="note" data-disclaimer="true">Claude is AI and can make mistakes.</div>
                <button data-cds="Button" type="button">Skip</button>
              </div>
            </div>
          </div>
        </div>
      `;

      expect(findCoworkControlsAnchor(findDisclaimerMount())).toBeNull();
    });

    it("returns null for null or detached mounts", () => {
      expect(findCoworkControlsAnchor(null)).toBeNull();
      document.body.innerHTML = coworkRow(`<button data-cds="Button" type="button">Skip</button>`);
      const mount = findDisclaimerMount()!;
      mount.remove();
      expect(findCoworkControlsAnchor(mount)).toBeNull();
    });
  });
});

describe("pickControlSize", () => {
  const button = (height: number, radius = "8px", width = height): HTMLElement => {
    const el = document.createElement("button");
    el.style.borderTopLeftRadius = radius;
    el.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: width, bottom: height, width, height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    document.body.appendChild(el);
    return el;
  };

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("takes the height most of Claude's buttons share, and its corner radius", () => {
    // +, mic, voice at 32px; a 36px send button and a 28px model chip.
    const size = pickControlSize([button(32), button(32), button(32), button(36, "18px"), button(28)]);
    expect(size).toEqual({ height: 32, radius: 8 });
  });

  it("ignores our own buttons, hidden ones and odd sizes", () => {
    const host = document.createElement("div");
    host.id = "claude-usage-bar-root";
    document.body.appendChild(host);
    const ours = button(24);
    const ours2 = button(24);
    host.append(ours, ours2);
    const size = pickControlSize([ours, ours2, button(32), button(0), button(80), button(32, "8px", 0)]);
    expect(size?.height).toBe(32);
  });

  it("caps a pill radius at half the height, and reports none when there's nothing to measure", () => {
    expect(pickControlSize([button(32, "9999px")])).toEqual({ height: 32, radius: 16 });
    expect(pickControlSize([button(32, "0px")])).toEqual({ height: 32, radius: null });
    expect(pickControlSize([])).toBeNull();
  });
});
