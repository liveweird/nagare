import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardToolbar } from "./BoardToolbar";

describe("board toolbar", () => {
  afterEach(cleanup);

  it("returns focus to More after selecting an action or pressing Escape", async () => {
    const user = userEvent.setup();
    const onImport = vi.fn();
    const onOpenArchive = vi.fn();
    const optionsTrigger = createRef<HTMLElement>();
    render(<BoardToolbar projectName="Website refresh" cardCount={5} laneCount={2} linesEnabled={false}
      search={{ panelId: "search-filters", expanded: false, count: 0, onToggle: vi.fn() }}
      onToggleLines={vi.fn()} onOpenTools={vi.fn()} createTrigger={createRef<HTMLButtonElement>()}
      onCreate={vi.fn()} optionsTrigger={optionsTrigger} onImport={onImport} onExport={vi.fn()}
      exportBusy={false} archiveHref="/boards/website-refresh/archive" onOpenArchive={onOpenArchive} />);

    const options = screen.getByText("More", { exact: true });
    const disclosure = options.closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    await user.click(options);
    await user.click(screen.getByRole("button", { name: /^Import JSON$/ }));
    expect(onImport).toHaveBeenCalledExactlyOnceWith("json");
    expect(disclosure).not.toHaveAttribute("open");
    expect(options).toHaveFocus();

    await user.click(options);
    screen.getByRole("button", { name: /^Export JSON$/ }).focus();
    await user.keyboard("{Escape}");
    expect(disclosure).not.toHaveAttribute("open");
    expect(options).toHaveFocus();

    await user.click(options);
    await user.click(screen.getByRole("link", { name: /^Archive$/ }));
    expect(disclosure).not.toHaveAttribute("open");
    expect(onOpenArchive).toHaveBeenCalledOnce();
  });
});
