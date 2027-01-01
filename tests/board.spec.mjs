import { readFile } from "node:fs/promises";
import { expect, test, webkit } from "@playwright/test";
import { connectMcp } from "./mcp-client.mjs";

const origin = "http://127.0.0.1:8080";
const project = process.env.NAGARE_AGENT_PROJECT;
const owner = process.env.NAGARE_OWNER_TOKEN;
const agent = process.env.NAGARE_AGENT_TOKEN;
const title = "Check laptop handoff from an agent";
const question = "Can the release use the existing configuration?";
const answer = "Yes, use the existing configuration.";
const cardsUrl = `${origin}/api/v1/projects/${project}/cards`;
const ownerHeaders = { Authorization: "Bearer " + owner };

test.use({ viewport: { width: 1280, height: 800 } });

async function signInOwner(page) {
    const connected = page.waitForResponse((response) => response.url() === origin + "/api/v1/events" && response.ok());
    await page.getByLabel("Owner token").fill(owner);
    await page.getByRole("button", { name: "Open Nagare" }).click();
    await connected;
}

async function openOwnerBoard(page, url = origin) {
    const shell = await page.goto(url);
    expect(shell.headers()["x-frame-options"]).toBe("DENY");
    await signInOwner(page);
}

async function openBoardOptions(page) {
    const options = page.locator(".board-options");
    const trigger = options.locator(":scope > summary");
    if (await options.getAttribute("open") === null) await trigger.click();
}

async function openInbox(page) {
    const navigation = page.getByRole("navigation", { name: "Nagare navigation" });
    await navigation.getByRole("button", { name: /Needs you/ }).click();
    await expect(page.getByRole("heading", { name: "Needs you" })).toBeVisible();
}

test("the header shows backend outages and recovers without a page reload", async ({ page }) => {
    await page.clock.install();
    const firstCheck = Promise.withResolvers();
    const recoveryCheck = Promise.withResolvers();
    let checks = 0;
    await page.route("**/healthz", async (route) => {
        checks += 1;
        if (checks === 2) {
            await route.fulfill({ status: 503, json: { title: "Service Unavailable" } });
        } else {
            if (checks === 1) await firstCheck.promise;
            if (checks === 3) await recoveryCheck.promise;
            await route.continue();
        }
    });

    try {
        await openOwnerBoard(page);
        const header = page.getByRole("banner");
        const checking = header.getByRole("status", { name: "Checking backend connection" });
        const reachable = header.getByRole("status", { name: "Backend reachable" });
        const unreachable = header.getByRole("status", { name: "Backend unreachable" });
        const tooltip = page.getByRole("tooltip");
        await expect(checking).toBeVisible();

        firstCheck.resolve();
        await expect(reachable).toBeVisible();
        await header.getByRole("button", { name: "Expand navigation" }).focus();
        await page.keyboard.press("Tab");
        await expect(reachable).toBeFocused();
        await expect(tooltip).toContainText("Last successful check");
        await page.keyboard.press("Escape");
        await expect(tooltip).toBeHidden();
        await expect(reachable).toBeFocused();

        await page.clock.fastForward(15_000);
        await expect(unreachable).toBeVisible();
        await header.getByRole("button", { name: "Expand navigation" }).focus();
        await unreachable.hover();
        await expect(tooltip).toContainText("HTTP 503");
        await expect(tooltip).toContainText("Last successful check");
        await page.keyboard.press("Escape");
        await expect(tooltip).toBeHidden();

        await page.clock.fastForward(5_000);
        await expect(checking).toBeVisible();
        recoveryCheck.resolve();
        await expect(reachable).toBeVisible();

        for (const width of [320, 768, 1024, 1440]) {
            await page.setViewportSize({ width, height: 800 });
            await expect(reachable).toBeInViewport();
            await reachable.hover();
            await expect(tooltip).toBeInViewport({ ratio: 1 });
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await page.mouse.move(0, 0);
        }
    } finally {
        firstCheck.resolve();
        recoveryCheck.resolve();
    }
});

async function checkLocalSignIn(page, ticket) {
    if (!ticket) throw new Error("The isolated gateway did not provide a browser ticket");
    await page.addInitScript(({ origin, ticket }) => {
        if (location.origin !== origin || sessionStorage.getItem("local-launch-visited")) return;
        sessionStorage.setItem("local-launch-visited", "true");
        history.replaceState(null, "", `/#nagare-ticket=${ticket}`);
    }, { origin, ticket });

    const redeemed = page.waitForResponse((response) => response.url() === origin + "/api/v1/browser-session" && response.request().method() === "POST");
    await page.goto(origin);
    expect((await redeemed).status()).toBe(204);
    const navigation = page.getByRole("navigation", { name: "Nagare navigation" });
    await expect(navigation).toBeVisible();
    await expect(page).toHaveURL(/\/boards\/[^/#]+$/);

    const events = page.waitForResponse((response) => response.url() === origin + "/api/v1/events" && response.ok());
    await page.reload();
    await expect(navigation).toBeVisible();
    await events;
    await page.getByLabel("Owner details").click();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await expect(page.getByLabel("Owner token")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Owner token")).toBeVisible();
}

test("a local launch signs in, survives reload, and revokes the session on disconnect", async ({ page }) => {
    await checkLocalSignIn(page, process.env.NAGARE_TEST_BROWSER_TICKET);
});

test("local sign-in and refresh work in WebKit on HTTP loopback", async () => {
    const browser = await webkit.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        await checkLocalSignIn(page, process.env.NAGARE_TEST_WEBKIT_TICKET);
    } finally {
        await browser.close();
    }
});

test("the first board read shows progress and retry, and a failed refresh preserves cards", async ({ page, request }) => {
    const board = { slug: "browser-board-loading", name: "Board loading check" };
    const projectUrl = `${origin}/api/v1/projects/${board.slug}`;
    const title = "Keep the loaded board visible";
    expect((await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board })).status()).toBe(201);
    expect((await request.post(projectUrl + "/cards", { headers: ownerHeaders, data: { title } })).status()).toBe(201);

    const initial = Promise.withResolvers();
    let failReads = true;
    let slowRetry;
    await page.route(projectUrl + "/board", async (route) => {
        const failThisRead = failReads;
        const delay = slowRetry;
        await initial.promise;
        if (failThisRead) {
            await route.fulfill({ status: 503, json: { title: "Board unavailable", detail: "Try again shortly." } });
        } else {
            await delay?.promise;
            await route.continue();
        }
    });
    try {
        await openOwnerBoard(page, `${origin}/boards/${board.slug}`);
        await expect(page.getByText("Loading board…", { exact: true })).toBeVisible();
        await expect(page.getByText(/^0 cards/)).toHaveCount(0);
    } finally { initial.resolve(); }

    await expect(page.getByRole("alert").filter({ hasText: "Could not load this board" })).toBeVisible();
    failReads = false;
    await page.getByRole("button", { name: "Retry loading board" }).click();
    const card = page.getByRole("link", { name: `Open ${title}`, exact: true });
    await expect(card).toBeVisible();

    failReads = true;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.getByRole("alert").filter({ hasText: "Could not refresh this board" })).toBeVisible();
    await expect(card).toBeVisible();
    failReads = false;
    await page.getByRole("button", { name: "Retry refresh" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Could not refresh this board" })).toHaveCount(0);
    await expect(card).toBeVisible();

    failReads = true;
    await openInbox(page);
    await expect(page.getByRole("alert").filter({ hasText: "Some questions may be missing" })).toBeVisible();
    slowRetry = Promise.withResolvers();
    failReads = false;
    const retry = page.getByRole("button", { name: "Retry failed boards" });
    try {
        await retry.click();
        await expect(retry).toBeDisabled();
        await expect(page.getByRole("alert").filter({ hasText: "Some questions may be missing" })).toBeVisible();
        await expect(page.getByText("No work is waiting for your attention.")).toHaveCount(0);
    } finally { slowRetry.resolve(); }
    await expect(page.getByRole("alert").filter({ hasText: "Some questions may be missing" })).toHaveCount(0);
});

async function seedNarrowBoard(request, engine) {
    const board = { slug: `browser-narrow-quality-${engine}`, name: `Narrow board ${engine}` };
    const projectUrl = `${origin}/api/v1/projects/${board.slug}`;
    expect((await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board })).status()).toBe(201);
    const cards = ["Delivery", "Design"].flatMap((lane) => Array.from({ length: 6 }, (_, index) => ({
        ref: `${lane}-${index}`, lane, title: `${lane} task ${index + 1}`, status: "new",
    })));
    cards.push({ ref: "accepted", lane: "Delivery", title: "Accepted work", status: "accepted" });
    const imported = await request.post(projectUrl + "/imports/structured", {
        headers: ownerHeaders, data: { requestId: board.slug, cards },
    });
    expect(imported.status()).toBe(201);
    return board;
}

async function verifyNarrowBoard(page, board) {
    await page.setViewportSize({ width: 390, height: 700 });
    await openOwnerBoard(page, `${origin}/boards/${board.slug}`);
    const status = page.getByRole("combobox", { name: "Status", exact: true });
    const deliveryCard = page.getByRole("link", { name: "Open Delivery task 1", exact: true });
    await expect(status).toHaveValue("new");
    await expect(deliveryCard).toBeVisible();
    await status.selectOption("ready");
    await expect(page.getByText("No cards in Ready.", { exact: true })).toBeVisible();
    await expect(deliveryCard).toBeHidden();
    await page.setViewportSize({ width: 960, height: 740 });
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(status).toHaveValue("ready");
    await status.selectOption("new");

    const search = page.getByRole("button", { name: "Search", exact: true });
    await search.click();
    const filters = page.getByRole("search", { name: "Board search filters" });
    const searchTitle = filters.getByRole("searchbox", { name: "Title" });
    await expect(searchTitle).toBeFocused();
    await searchTitle.fill("Delivery task 1");
    await expect(page.getByText("1 of 13 cards match")).toBeVisible();
    await filters.getByRole("button", { name: "Clear filters" }).click();
    await searchTitle.press("Escape");
    await expect(search).toBeFocused();

    await deliveryCard.press("Enter");
    const details = page.getByRole("dialog", { name: "Delivery task 1", exact: true });
    await expect(details).toBeVisible();
    const move = details.getByRole("button", { name: "Move card", exact: true });
    await move.press("Enter");
    await expect(details.getByRole("combobox", { name: "Status", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(move).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
    await expect(deliveryCard).toBeFocused();

    const scroller = page.getByRole("region", { name: `${board.name} Kanban board` });
    const sticky = scroller.locator(".swimlane-headings");
    const lane = scroller.getByRole("link", { name: "Design", exact: true });
    const firstDesignCard = scroller.getByRole("link", { name: "Open Design task 1", exact: true });
    const scrollPosition = (await lane.boundingBox()).y - (await sticky.boundingBox()).y - 10;
    await scroller.evaluate((element, top) => { element.scrollTop = top; }, scrollPosition);
    await firstDesignCard.evaluate((element) => element.focus({ preventScroll: true }));
    await page.keyboard.press("Shift+Tab");
    await expect(lane).toBeFocused();
    await expect.poll(async () => {
        const linkRect = await lane.boundingBox();
        const stickyRect = await sticky.boundingBox();
        return linkRect.y >= stickyRect.y + stickyRect.height - 1;
    }).toBe(true);

    const trigger = page.getByRole("button", { name: "Expand navigation" });
    await trigger.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    const close = drawer.getByRole("button", { name: "Close navigation" });
    await expect(close).toBeFocused();
    expect(await page.locator("main").evaluate((element) => element.inert)).toBe(true);
    await page.keyboard.press("Tab");
    await expect(drawer.getByRole("button", { name: "Needs you" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.locator("main").evaluate((element) => element.inert)).toBe(false);
    await trigger.click();
    await drawer.getByRole("button", { name: "New project" }).click();
    await expect(drawer.getByRole("textbox", { name: "Name" })).toBeFocused();
    await drawer.getByRole("textbox", { name: "Name" }).fill(board.name);
    await drawer.getByRole("textbox", { name: "Slug" }).fill(board.slug);
    await drawer.getByRole("button", { name: "Create", exact: true }).click();
    await expect(drawer.getByRole("alert")).toBeVisible();
    await drawer.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.mouse.click(375, 350);
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await trigger.click();
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools" }).click();
    const tools = page.getByRole("dialog", { name: `${board.name} tools` });
    await expect(tools).toBeVisible();
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(drawer).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(tools).toHaveCount(0);
}

test("a narrow board opens on work and keeps keyboard focus reachable", async ({ page, request }) => {
    await verifyNarrowBoard(page, await seedNarrowBoard(request, "chromium"));
});

test("narrow board navigation and sticky focus also work in WebKit", async ({ request }) => {
    const board = await seedNarrowBoard(request, "webkit");
    const browser = await webkit.launch();
    try {
        await verifyNarrowBoard(await browser.newPage(), board);
    } finally { await browser.close(); }
});

test("board and task links survive history navigation, reload, and a fresh sign-in", async ({ page, context, request }) => {
    const board = { slug: "zz-bookmark-board", name: "Bookmark check" };
    const cardTitle = "Reopen a saved task";
    const projectResponse = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board });
    expect(projectResponse.status()).toBe(201);
    const created = await request.post(`${origin}/api/v1/projects/${board.slug}/cards`, { headers: ownerHeaders, data: { title: cardTitle } });
    expect(created.status()).toBe(201);
    const card = await created.json();
    const boardPath = `/boards/${board.slug}`;
    const cardPath = `${boardPath}/cards/${card.id}`;

    await page.emulateMedia({ colorScheme: "light" });
    await openOwnerBoard(page);
    const boardLink = page.getByRole("link", { name: board.name, exact: true });
    await expect(boardLink).toHaveAttribute("href", boardPath);
    await boardLink.click();
    await expect(page).toHaveURL(origin + boardPath);
    const cardLink = page.getByRole("link", { name: `Open ${cardTitle}`, exact: true });
    const tile = page.locator(".board-card").filter({ has: cardLink });
    const taskId = tile.getByText(`#${card.id}`, { exact: true });
    await expect(taskId).toBeVisible();
    const cardColors = () => tile.evaluate((element) => {
        const canvas = document.createElement("canvas").getContext("2d");
        const rgb = (color) => {
            canvas.clearRect(0, 0, 1, 1);
            canvas.fillStyle = color;
            canvas.fillRect(0, 0, 1, 1);
            return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const luminance = (color) =>
            rgb(color).map((value) => value / 255)
                .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
                .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
        const difference = (color, surface) => {
            const base = rgb(surface);
            return Math.hypot(...rgb(color).map((channel, index) => channel - base[index]));
        };
        const cell = getComputedStyle(element.closest(".swimlane-cell"));
        const card = getComputedStyle(element);
        const background = card.backgroundColor;
        const laneBackground = cell.backgroundColor;
        const backdrop = luminance(background);
        const contrast = (foreground, background) => (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
        const badge = getComputedStyle(element.querySelector(".card-id"));
        return {
            background,
            laneBackground,
            cardTint: difference(background, card.getPropertyValue("--surface-raised")),
            laneTint: difference(laneBackground, cell.getPropertyValue("--surface")),
            titleContrast: contrast(luminance(getComputedStyle(element.querySelector("a")).color), backdrop),
            metadataContrast: contrast(luminance(getComputedStyle(element.querySelector("footer")).color), backdrop),
            idContrast: contrast(luminance(badge.color), luminance(badge.backgroundColor)),
            idBackground: badge.backgroundColor,
        };
    });
    const lightDefault = await cardColors();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-appearance", "dark");
    const darkDefault = await cardColors();
    await page.emulateMedia({ colorScheme: "light" });
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools" }).click();
    const projectTools = page.getByRole("dialog", { name: `${board.name} tools` });
    await projectTools.getByRole("button", { name: "Column colors" }).click();
    await projectTools.getByRole("combobox", { name: "New", exact: true }).selectOption("green");
    await projectTools.getByRole("button", { name: "Close project tools" }).click();
    const newColumn = page.locator(".swimlane-status.status-new");
    await expect(newColumn).toHaveAttribute("data-column-color", "green");
    for (const [mode, defaults] of [["light", lightDefault], ["dark", darkDefault]]) {
        await page.emulateMedia({ colorScheme: mode });
        await expect(page.locator("html")).toHaveAttribute("data-appearance", mode);
        const colors = await cardColors();
        expect(colors.background).not.toBe(defaults.background);
        expect(colors.laneBackground).not.toBe(defaults.laneBackground);
        expect(colors.laneTint).toBeGreaterThan(0);
        expect(colors.laneTint).toBeLessThan(colors.cardTint);
        expect(colors.titleContrast).toBeGreaterThanOrEqual(4.5);
        expect(colors.metadataContrast).toBeGreaterThanOrEqual(4.5);
        expect(colors.idContrast).toBeGreaterThanOrEqual(4.5);
        expect(colors.idBackground).not.toBe(colors.background);
    }
    await page.setViewportSize({ width: 390, height: 800 });
    const boardGrid = page.getByRole("region", { name: `${board.name} Kanban board` });
    await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("new");
    await expect(boardGrid.getByText(`#${card.id}`, { exact: true })).toBeVisible();
    expect(await tile.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(cardLink).toHaveAttribute("href", cardPath);
    await cardLink.click();
    const details = page.getByRole("complementary", { name: `Card details: ${cardTitle}` });
    await expect(details).toBeVisible();
    await expect(page).toHaveURL(origin + cardPath);
    await page.goBack();
    await expect(page).toHaveURL(origin + boardPath);
    await expect(details).toHaveCount(0);
    await page.goForward();
    await expect(details).toBeVisible();

    await page.reload();
    await signInOwner(page);
    await expect(page).toHaveURL(origin + cardPath);
    await expect(details).toBeVisible();
    await expect(newColumn).toHaveAttribute("data-column-color", "green");
    await expect(tile).not.toHaveCSS("background-color", darkDefault.background);

    const direct = await context.newPage();
    try {
        await openOwnerBoard(direct, origin + cardPath);
        const directDetails = direct.getByRole("complementary", { name: `Card details: ${cardTitle}` });
        await expect(directDetails).toBeVisible();
        await directDetails.getByRole("button", { name: "Close card details" }).click();
        await expect(direct).toHaveURL(origin + boardPath);
        await expect(direct.getByRole("link", { name: `Open ${cardTitle}`, exact: true })).toBeVisible();
    } finally {
        await direct.close();
    }

    const move = details.getByRole("button", { name: "Move card", exact: true });
    await expect(details.getByRole("form", { name: "Move card" })).toHaveCount(0);
    await move.click();
    await details.getByRole("combobox", { name: "Status", exact: true }).selectOption("accepted");
    await details.getByRole("button", { name: "Apply move", exact: true }).click();
    await expect(move).toBeFocused();
    await expect(tile).toHaveCSS("background-color", darkDefault.background);
    expect((await cardColors()).laneBackground).toBe(darkDefault.laneBackground);
});

test("full-screen card details keep the draft, trap focus, and restore the board", async ({ page, request }) => {
    const title = "Expand a task while editing";
    const { url, ids: [id] } = await seedBoard(request, {
        slug: "zz-full-screen-details", name: "Full-screen details check",
    }, [{ title, lane: "Delivery", status: "ready" }]);
    await openOwnerBoard(page, url);
    const link = page.getByRole("link", { name: `Open ${title}`, exact: true });
    await link.press("Enter");
    const frame = page.getByRole("dialog", { name: title, exact: true });
    const details = frame.getByRole("complementary", { name: `Card details: ${title}` });
    const expand = details.getByRole("button", { name: "Expand card details", exact: true });
    const restore = details.getByRole("button", { name: "Restore side pane", exact: true });
    const close = details.getByRole("button", { name: "Close card details", exact: true });
    const isModal = () => frame.evaluate((dialog) => dialog.matches(":modal"));
    expect(await isModal()).toBe(false);
    const pane = await frame.boundingBox();
    expect(pane.width).toBeLessThan(1280);

    await details.getByRole("button", { name: "Edit details" }).click();
    const draft = details.getByLabel("Description", { exact: true });
    await draft.fill("Keep this draft when expanding.");
    await expand.press("Enter");
    expect(await isModal()).toBe(true);
    await expect(restore).toBeFocused();
    await expect(page).toHaveURL(`${url}/cards/${id}`);
    await expect(draft).toHaveValue("Keep this draft when expanding.");
    expect(await frame.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    expect(await frame.evaluate((dialog) => {
        const outside = document.querySelector(".board-card .card-link");
        outside.focus();
        return dialog.contains(document.activeElement);
    })).toBe(true);

    await draft.fill("Updated in the full-screen editor.");
    await details.locator(".card-metadata").scrollIntoViewIfNeeded();
    await expect(restore).toBeInViewport({ ratio: 1 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await restore.press("Enter");
    expect(await isModal()).toBe(false);
    await expect(expand).toBeFocused();
    await expect(draft).toHaveValue("Updated in the full-screen editor.");
    await details.getByRole("button", { name: "Save details" }).click();
    await expect(details.getByText("Updated in the full-screen editor.", { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 390, height: 800 });
    await expect.poll(isModal).toBe(true);
    await expect(expand).toHaveCount(0);
    expect(await frame.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 800 });
    let archives = 0;
    page.on("request", (sent) => {
        if (sent.method() === "POST" && sent.url().endsWith(`/cards/${id}/archive`)) archives++;
    });
    const actions = details.getByRole("group", { name: "Card workflows", exact: true });
    const archive = actions.getByRole("button", { name: "Archive card", exact: true });
    await expect(archive).toBeInViewport({ ratio: 1 });
    await archive.press("Enter");
    const archiveDialog = page.getByRole("dialog", { name: "Archive card", exact: true });
    const cancelArchive = archiveDialog.getByRole("button", { name: "Cancel", exact: true });
    await expect(archiveDialog).toHaveAccessibleDescription(`Archive ${title}? Its history stays available in Archive.`);
    await expect(cancelArchive).toBeFocused();
    await cancelArchive.press("Escape");
    await expect(archiveDialog).toHaveCount(0);
    await expect(archive).toBeFocused();
    await expect.poll(isModal).toBe(true);
    expect(archives).toBe(0);
    await expect(page).toHaveURL(`${url}/cards/${id}`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(isModal).toBe(false);
    await expand.press("Enter");
    await page.keyboard.press("Escape");
    await expect(frame).toHaveCount(0);
    await expect(link).toBeFocused();
    await link.press("Enter");
    expect(await isModal()).toBe(false);
    await expand.press("Enter");
    await close.click();
    await expect(page).toHaveURL(url);
    await expect(link).toBeFocused();
});

test("a long task title leaves room to edit in short viewports", async ({ page, request }) => {
    const title = "W".repeat(200);
    const { url, ids: [id] } = await seedBoard(request, {
        slug: "zz-short-details", name: "Short details check",
    }, [{ title, lane: "Delivery", status: "ready" }]);
    await page.setViewportSize({ width: 712, height: 330 });
    await openOwnerBoard(page, `${url}/cards/${id}`);
    const details = page.getByRole("complementary", { name: `Card details: ${title}` });
    const body = details.locator(".task-details-body");
    const close = details.getByRole("button", { name: "Close card details", exact: true });
    const edit = details.getByRole("button", { name: "Edit details", exact: true });
    expect(await body.evaluate((element) => element.clientHeight)).toBeGreaterThan(40);
    await edit.click();
    const draft = details.getByLabel("Description", { exact: true });
    await draft.fill("A short window still allows editing.");

    await page.setViewportSize({ width: 320, height: 240 });
    expect(await body.evaluate((element) => element.clientHeight)).toBeGreaterThan(40);
    await expect(draft).toHaveValue("A short window still allows editing.");
    await draft.fill("Updated at phone width.");
    await expect(close).toBeInViewport({ ratio: 1 });
    await details.getByRole("button", { name: "Save details", exact: true }).click();
    await expect(details.getByText("Updated at phone width.", { exact: true })).toBeVisible();
});

test("the owner can send Feedback back with a note, approve Release, or archive it", async ({ page, request }) => {
    const project = { slug: "zz-feedback-review", name: "Feedback review board" };
    const base = `${origin}/api/v1/projects/${project.slug}`;
    const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: project });
    expect(created.status()).toBe(201);
    const changes = "Review checkout changes";
    const approval = "Review the release draft";
    const abandoned = "Review work we no longer need";
    const imported = await request.post(`${base}/imports/structured`, {
        headers: ownerHeaders,
        data: { requestId: "feedback-browser-review", cards: [changes, approval, abandoned].map((title, index) => ({
            ref: String(index), title, lane: "Checkout", status: "feedback",
        })) },
    });
    expect(imported.status()).toBe(201);
    const { cardIds } = await imported.json();
    await openOwnerBoard(page, `${origin}/boards/${project.slug}`);
    const status = (name) => page.getByRole("heading", { name, exact: true });
    const column = (name) => status(name).locator("..");
    const link = (title) => page.getByRole("link", { name: `Open ${title}`, exact: true });
    const card = (index) => page.locator(`[data-board-card="${cardIds[index]}"]`);

    await expect(status("Feedback")).toBeVisible();
    await expect(status("Release")).toBeVisible();
    const feedbackHeader = await status("Feedback").boundingBox();
    const releaseHeader = await status("Release").boundingBox();
    expect(feedbackHeader.x + feedbackHeader.width).toBeLessThan(releaseHeader.x);
    await card(0).dragTo(column("Ready"));
    const details = page.getByRole("complementary", { name: `Card details: ${changes}` });
    const note = details.getByLabel("Feedback (optional)");
    const positionStatus = details.getByRole("combobox", { name: "Status", exact: true });
    await expect(note).toBeFocused();
    await expect(positionStatus).toHaveValue("ready");
    await expect(details.locator(".detail-status")).toHaveText("Feedback");
    await note.fill("Please add keyboard coverage for checkout.");
    await positionStatus.selectOption("feedback");
    await expect(details.getByRole("button", { name: "Archive card", exact: true })).toHaveAttribute("aria-disabled", "true");
    await positionStatus.selectOption("ready");
    await expect(note).toHaveValue("Please add keyboard coverage for checkout.");
    await details.getByRole("button", { name: "Apply move", exact: true }).press("Enter");
    await expect(details.locator(".detail-status")).toHaveText("Ready");
    await expect(details.getByText("Please add keyboard coverage for checkout.", { exact: true })).toBeVisible();
    await details.getByRole("button", { name: "Close card details" }).click();
    await expect(details).toHaveCount(0);

    await card(1).dragTo(column("Release"));
    const releasedInColumn = page.getByRole("group", { name: /^Checkout.* Release$/ });
    await expect(releasedInColumn.getByRole("link", { name: `Open ${approval}` })).toBeVisible();

    await link(abandoned).press("Enter");
    const abandonDetails = page.getByRole("complementary", { name: `Card details: ${abandoned}` });
    await abandonDetails.getByRole("button", { name: "Archive card", exact: true }).press("Enter");
    const archive = page.getByRole("dialog", { name: "Archive card", exact: true });
    await expect(archive.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await archive.getByRole("button", { name: "Confirm archive", exact: true }).press("Enter");
    await expect(link(abandoned)).toHaveCount(0);
    await openBoardOptions(page);
    await page.getByRole("link", { name: "Archive", exact: true }).click();
    await page.getByRole("link", { name: `Open archived ${abandoned}` }).click();
    await expect(page.getByRole("complementary", { name: `Card details: ${abandoned}` }).locator(".detail-status")).toHaveText("Feedback");
});

test("an MCP question and its browser answer reach both open tabs live", async ({ page, context }) => {
    const observer = await context.newPage();
    await Promise.all([openOwnerBoard(page), openOwnerBoard(observer)]);
    await Promise.all([openInbox(page), openInbox(observer)]);

    const rpc = await connectMcp(origin, agent);
    const created = await rpc({
        id: 2,
        method: "tools/call",
        params: { name: "create_card", arguments: { project, title, lane: "Quality" } },
    });
    expect(created.isError).not.toBe(true);
    const card = created.structuredContent;
    const requested = await rpc({
        id: 3,
        method: "tools/call",
        params: { name: "request_attention", arguments: { project, cardId: card.id, question, blocking: true, expectedVersion: card.version } },
    });
    expect(requested.isError).not.toBe(true);

    await Promise.all([
        expect(page.getByText(question, { exact: true })).toBeVisible({ timeout: 4_000 }),
        expect(observer.getByText(question, { exact: true })).toBeVisible({ timeout: 4_000 }),
    ]);
    await page.getByRole("button", { name: title, exact: true }).click();
    const details = page.getByRole("complementary", { name: "Card details: " + title });
    await expect(details.getByText(question)).toBeVisible();
    await details.getByLabel("Your answer").fill(answer);
    await details.getByRole("button", { name: "Answer and resolve" }).click();
    await expect(details.getByText(answer)).toBeVisible();
    await expect(details.getByRole("button", { name: "Request attention", exact: true })).toHaveCount(0);
    await expect(details.getByRole("button", { name: "Add comment", exact: true })).toBeVisible();
    await expect(observer.getByText(question, { exact: true })).toHaveCount(0, { timeout: 4_000 });
    await observer.close();
    await details.getByRole("button", { name: "Close card details" }).click();

    const board = page.getByRole("region", { name: /Kanban board/ });
    const frame = await board.boundingBox();
    expect(frame).not.toBeNull();
    for (const status of ["Ready", "In progress", "Feedback", "Release"]) {
        const header = await board.getByRole("heading", { name: new RegExp("^" + status + "$", "i") }).boundingBox();
        expect(header).not.toBeNull();
        expect(header.x).toBeGreaterThanOrEqual(frame.x);
        expect(header.x + header.width).toBeLessThanOrEqual(frame.x + frame.width);
    }

    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("new");
    await board.getByRole("link", { name: "Open " + title }).click();
    await expect(details.getByText(answer)).toBeVisible();

    for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(details.getByText(answer)).toBeVisible();
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        expect(fits, "the page should fit at width " + width).toBe(true);
    }
});

test("reconnection recovers a missed move without resetting the open board", async ({ page, request }) => {
    async function createCard(title, lane, description) {
        const response = await request.post(cardsUrl, { headers: ownerHeaders, data: { title, lane, description } });
        expect(response.status()).toBe(201);
        return response.json();
    }

    const lane = "Crowded review lane";
    const code = "release_step ".repeat(20).trim();
    const selected = await createCard("Keep this card selected through a reconnect", lane, `### Rollout notes\n\n\`\`\`sh\n${code}\n\`\`\``);
    await createCard("Keep this lane collapsed through a reconnect", "Release follow-up lane");
    for (let index = 1; index <= 18; index += 1) {
        await createCard(`Review rollout notes for integration scenario ${index} before the owner handoff`, lane);
    }
    const moved = await createCard("Reorder this card while a browser is disconnected", lane);
    const started = await request.post(`${cardsUrl}/${selected.id}/move`, {
        headers: ownerHeaders, data: { status: "in_progress", expectedVersion: selected.version },
    });
    expect(started.ok()).toBe(true);
    const model = "claude-browser-fixture-with-a-long-model-identifier";
    const run = {
        runId: "crowded-board-test-run", client: "claude_code", sequence: 1, state: "active",
        estimateMinutes: { min: 10, max: 20 }, usage: [{ model, inputTokens: 110, outputTokens: 14 }],
    };
    const report = (snapshot) => request.post(`${cardsUrl}/${selected.id}/runs`, {
        headers: { Authorization: "Bearer " + agent }, data: snapshot,
    });
    expect((await report(run)).ok()).toBe(true);

    const resume = Promise.withResolvers();
    let attempts = 0;
    await page.route("**/api/v1/events", async (route) => {
        attempts += 1;
        if (attempts === 1) {
            await route.fulfill({ contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
        } else {
            await resume.promise;
            await route.continue();
        }
    });

    try {
        await openOwnerBoard(page);
        await expect.poll(() => attempts).toBeGreaterThan(1);
        await page.getByRole("link", { name: project, exact: true }).click();
        const board = page.getByRole("region", { name: `${project} Kanban board` });
        const collapsedLane = board.getByRole("button", { name: /^Release follow-up lane/ });
        await collapsedLane.click();
        await expect(collapsedLane).toHaveAttribute("aria-expanded", "false");
        const selectedTile = board.locator(`[data-board-card="${selected.id}"]`);
        await expect(selectedTile.getByText("Active", { exact: true })).toBeVisible();
        await expect(selectedTile.getByText("~10–20m left", { exact: false })).toBeVisible();
        expect(await selectedTile.evaluate((tile) => tile.scrollWidth <= tile.clientWidth)).toBe(true);
        await board.getByRole("link", { name: "Open " + selected.title, exact: true }).click();
        const details = page.getByRole("complementary", { name: "Card details: " + selected.title });
        await expect(details.getByRole("heading", { name: "Rollout notes" })).toBeVisible();
        await expect(details.getByText(model, { exact: true })).toBeVisible();
        const block = details.locator("pre").filter({ hasText: code });
        await expect(block).toBeVisible();
        expect(await block.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
        expect(await details.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);
        const scroll = await board.evaluate((element) => { element.scrollTop = 160; return element.scrollTop; });
        expect(scroll).toBeGreaterThan(0);

        const response = await request.post(`${cardsUrl}/${moved.id}/move`, {
            headers: ownerHeaders, data: { status: "ready", expectedVersion: moved.version },
        });
        expect(response.ok()).toBe(true);
        const ready = board.getByRole("group", { name: /^Crowded review lane.* Ready$/ });
        const destinationCard = ready.getByRole("link", { name: "Open " + moved.title, exact: true });
        await expect(destinationCard).toHaveCount(0);

        resume.resolve();
        await expect(destinationCard).toHaveCount(1, { timeout: 4_000 });
        await expect(details).toBeVisible();
        await expect(collapsedLane).toHaveAttribute("aria-expanded", "false");
        expect(await board.evaluate((element) => element.scrollTop)).toBe(scroll);
        expect((await report({ ...run, sequence: 2, state: "idle", estimateMinutes: null })).ok()).toBe(true);
        await expect(details.getByText("Idle", { exact: true })).toBeVisible({ timeout: 4_000 });
    } finally {
        resume.resolve();
    }
});

test("live status moves animate visible cards while preserving focus and board state", async ({ page, request }) => {
    const motionProject = { slug: "zz-live-card-motion", name: "Live card motion" };
    const base = `${origin}/api/v1/projects/${motionProject.slug}`;
    const lane = "Motion lane";
    const title = "Follow the moving card";
    const projectResponse = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: motionProject });
    expect(projectResponse.status()).toBe(201);
    const created = await request.post(`${base}/cards`, { headers: ownerHeaders, data: { title, lane } });
    expect(created.status()).toBe(201);
    let card = await created.json();
    async function move(status) {
        const response = await request.post(`${base}/cards/${card.id}/move`, {
            headers: ownerHeaders, data: { status, expectedVersion: card.version },
        });
        expect(response.ok()).toBe(true);
        card = await response.json();
    }
    await move("ready");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.addInitScript(() => {
        const animate = Element.prototype.animate;
        window.cardMotions = [];
        Element.prototype.animate = function (keyframes, options) {
            const animation = animate.call(this, keyframes, options);
            if (this.hasAttribute("data-board-card-motion")) {
                animation.pause();
                animation.currentTime = 0;
                window.cardMotions.push({ animation, element: this });
            }
            return animation;
        };
    });

    await openOwnerBoard(page, `${origin}/boards/${motionProject.slug}`);
    const board = page.getByRole("region", { name: `${motionProject.name} Kanban board` });
    const laneToggle = board.getByRole("button", { name: /^Motion lane/ });
    const link = board.getByRole("link", { name: `Open ${title}`, exact: true });
    const motion = board.locator(`[data-board-card="${card.id}"] [data-board-card-motion]`);
    await link.click();
    const details = page.getByRole("complementary", { name: `Card details: ${title}` });
    const detailStatus = details.locator(".detail-status");
    await expect(detailStatus).toHaveText("Ready");
    await link.focus();
    const scroll = await board.evaluate((element) => { element.scrollLeft = 24; return element.scrollLeft; });
    expect(scroll).toBeGreaterThan(0);
    const start = await motion.boundingBox();
    expect(start).not.toBeNull();

    await move("in_progress");
    await expect(detailStatus).toHaveText("In progress");
    await expect(link).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.cardMotions.length)).toBe(1);
    const positions = await motion.evaluate((element) => {
        const { animation, element: animatedElement } = window.cardMotions[0];
        if (animatedElement !== element) throw new Error("The new card tile should be the animated element");
        const before = element.getBoundingClientRect();
        const duration = animation.effect.getComputedTiming().duration;
        animation.currentTime = duration / 2;
        const midway = element.getBoundingClientRect();
        animation.finish();
        const after = element.getBoundingClientRect();
        return { before: before.x, midway: midway.x, after: after.x };
    });
    expect(positions.before).toBeCloseTo(start.x, 0);
    expect(positions.midway).toBeGreaterThan(positions.before);
    expect(positions.midway).toBeLessThan(positions.after);
    expect(await board.evaluate((element) => element.scrollLeft)).toBe(scroll);

    await move("on_hold");
    await expect(detailStatus).toHaveText("On hold");
    await expect(link).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.cardMotions.length)).toBe(2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => page.evaluate(() => window.cardMotions[1].animation.playState)).toBe("idle");
    const heading = details.getByRole("heading", { name: title, exact: true });
    await heading.focus();
    await move("ready");
    await expect(detailStatus).toHaveText("Ready");
    await expect(heading).toBeFocused();
    expect(await page.evaluate(() => window.cardMotions.length)).toBe(2);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await laneToggle.click();
    await move("in_progress");
    await expect(detailStatus).toHaveText("In progress");
    await expect(laneToggle).toHaveAttribute("aria-expanded", "false");
    await expect(link).toHaveCount(0);
    expect(await page.evaluate(() => window.cardMotions.length)).toBe(2);
});

async function seedBoard(request, project, cards) {
    const base = `${origin}/api/v1/projects/${project.slug}`;
    const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: project });
    expect(created.status()).toBe(201);
    const imported = await request.post(`${base}/imports/structured`, {
        headers: ownerHeaders,
        data: { requestId: project.slug, cards: cards.map((card, index) => ({ ref: String(index), ...card })) },
    });
    expect(imported.status()).toBe(201);
    return { base, url: `${origin}/boards/${project.slug}`, ids: (await imported.json()).cardIds };
}

test("card details show repeated status visits and update after an external move", async ({ page, request }) => {
    const title = "Status history from an open card";
    const { base, url, ids: [id] } = await seedBoard(request, {
        slug: "zz-status-history-check", name: "Status history check",
    }, [{ title, lane: "Delivery", status: "ready" }]);
    let version = 1;
    const move = async status => {
        const response = await request.post(`${base}/cards/${id}/move`, {
            headers: ownerHeaders, data: { status, expectedVersion: version },
        });
        expect(response.status()).toBe(200);
        version = (await response.json()).version;
    };
    await move("in_progress");
    await move("on_hold");
    await openOwnerBoard(page, `${url}/cards/${id}`);
    const details = page.getByRole("complementary", { name: `Card details: ${title}` });
    const history = details.getByRole("region", { name: "Status history" });
    const rows = history.getByRole("listitem");
    await expect(rows.locator("strong")).toHaveText(["Ready", "In progress", "On hold"]);
    await expect(rows.last()).toContainText("Ongoing");

    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools", exact: true }).click();
    const tools = page.getByRole("dialog", { name: "Status history check tools" });
    await tools.getByRole("button", { name: "Column colors", exact: true }).click();
    await tools.getByRole("combobox", { name: "Ready", exact: true }).selectOption("amber");
    await tools.getByRole("combobox", { name: "In progress", exact: true }).selectOption("blue");
    await tools.getByRole("button", { name: "Close project tools" }).click();
    const bars = history.locator(".status-history-bar");
    const readyColumn = page.locator(".swimlane-status.status-ready[data-column-color='amber']");
    const progressColumn = page.locator(".swimlane-status.status-in_progress[data-column-color='blue']");
    const columnAccent = (column) => column.evaluate((element) => getComputedStyle(element).borderTopColor);
    for (const mode of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: mode });
        await expect(page.locator("html")).toHaveAttribute("data-appearance", mode);
        await expect(bars.nth(0)).toHaveCSS("background-color", await columnAccent(readyColumn));
        await expect(bars.nth(1)).toHaveCSS("background-color", await columnAccent(progressColumn));
    }

    const heading = details.getByRole("heading", { name: title, exact: true });
    await heading.focus();
    await move("in_progress");
    await expect(rows.locator("strong")).toHaveText(["Ready", "In progress", "On hold", "In progress"]);
    await expect(rows.filter({ hasText: "Ongoing" })).toHaveCount(1);
    await expect(rows.last()).toContainText("Ongoing");
    await expect(bars.last()).toHaveCSS("background-color", await columnAccent(progressColumn));
    await expect(heading).toBeFocused();
});

test("the board switches grouping and supports bookmarks for a single lane and its cards", async ({ page, request }) => {
    const project = { slug: "zz-lane-view-check", name: "Lane view check" };
    const lane = "API / café #2";
    const { url, ids } = await seedBoard(request, project, [
        { title: "First API task", lane, status: "ready" },
        { title: "Studio task", lane: "Studio", status: "ready" },
        { title: "Second API task", lane, status: "ready" },
    ]);
    await openOwnerBoard(page, url);
    const board = page.getByRole("region", { name: `${project.name} Kanban board` });
    const grouping = page.getByRole("button", { name: "Group by lane", exact: true });
    const laneLink = board.getByRole("link", { name: lane, exact: true });
    const cardLink = board.getByRole("link", { name: "Open First API task", exact: true });
    const details = page.getByRole("complementary", { name: "Card details: First API task" });
    await openBoardOptions(page);
    await expect(grouping).toHaveAttribute("aria-pressed", "true");
    await expect(laneLink).toBeVisible();
    await cardLink.click();

    await openBoardOptions(page);
    await grouping.press("Enter");
    await expect(grouping).toBeFocused();
    await expect(grouping).toHaveAttribute("aria-pressed", "false");
    await expect(laneLink).toHaveCount(0);
    await expect(board.getByRole("group", { name: "Ready", exact: true }).getByRole("link", { name: /^Open / }))
        .toHaveText(["First API task", "Studio task", "Second API task"]);
    await expect(details).toBeVisible();
    await grouping.click();
    await details.getByRole("button", { name: "Close card details" }).click();

    const laneUrl = `${url}/lanes/${encodeURIComponent(lane)}`;
    await expect(laneLink).toHaveAttribute("href", new URL(laneUrl).pathname);
    await laneLink.press("Enter");
    await expect(page).toHaveURL(laneUrl);
    const allLanes = page.getByRole("link", { name: "All lanes", exact: true });
    await expect(allLanes).toBeFocused();
    await expect(board.getByRole("link", { name: "Open Studio task", exact: true })).toHaveCount(0);
    await expect(board.getByRole("link", { name: "Open Second API task", exact: true })).toBeVisible();
    await cardLink.click();
    await expect(page).toHaveURL(`${laneUrl}/cards/${ids[0]}`);
    await expect(details).toBeVisible();

    await page.reload();
    await signInOwner(page);
    await expect(page).toHaveURL(`${laneUrl}/cards/${ids[0]}`);
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Close card details" }).click();
    await expect(page).toHaveURL(laneUrl);
    await allLanes.press("Enter");
    await expect(page).toHaveURL(url);
    await expect(page.getByText("More", { exact: true })).toBeFocused();
    await expect(board.getByRole("link", { name: "Open Studio task", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(laneUrl);
    await expect(board.getByRole("link", { name: "Open Studio task", exact: true })).toHaveCount(0);
});

test("a crowded lane's card pile can collapse independently and follows live rank changes", async ({ page, request }) => {
    const project = { slug: "zz-board-pile-check", name: "Card pile check" };
    const { base, url, ids } = await seedBoard(request, project, [
        { title: "Ready front", lane: "Delivery", status: "ready" },
        { title: "Ready second", lane: "Delivery", status: "ready" },
        { title: "Ready third", lane: "Delivery", status: "ready" },
        { title: "Working front", lane: "Delivery", status: "in_progress" },
        { title: "Working second", lane: "Delivery", status: "in_progress" },
        { title: "Support front", lane: "Support", status: "ready" },
        { title: "Support second", lane: "Support", status: "ready" },
    ]);
    await openOwnerBoard(page, url);
    const board = page.getByRole("region", { name: `${project.name} Kanban board` });
    const link = (name) => board.getByRole("link", { name: `Open ${name}`, exact: true });
    const collapse = board.getByRole("button", { name: "Collapse Ready cards in Delivery", exact: true });
    const expand = board.getByRole("button", { name: "Show 2 more cards in Ready, Delivery", exact: true });
    const cardFontSize = await link("Ready front").evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const collapseFontSize = await collapse.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(collapseFontSize).toBeLessThan(cardFontSize);
    expect((await collapse.boundingBox()).height).toBeGreaterThanOrEqual(24);
    await collapse.press("Enter");
    await expect(expand).toBeFocused();
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expect(link("Ready front")).toBeVisible();
    await expect(link("Ready second")).toHaveCount(0);
    await expect(link("Ready third")).toHaveCount(0);
    await expect(link("Working second")).toBeVisible();
    await expect(link("Support second")).toBeVisible();

    await link("Ready front").focus();
    const card = await request.get(`${base}/cards/${ids[1]}`, { headers: ownerHeaders });
    expect(card.ok()).toBe(true);
    const changed = await request.post(`${base}/cards/${ids[1]}/reorder`, {
        headers: ownerHeaders, data: { expectedVersion: (await card.json()).version, beforeCardId: ids[0] },
    });
    expect(changed.ok()).toBe(true);
    await expect(link("Ready second")).toBeVisible();
    await expect(link("Ready front")).toHaveCount(0);
    await expect(expand).toBeFocused();
    await expand.press("Space");
    await expect(collapse).toBeFocused();
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    await expect(link("Ready front")).toBeVisible();
    await expect(link("Ready third")).toBeVisible();
});

test("dragging cards within a status persists rank across board views and tabs", async ({ page, context, request }) => {
    const project = { slug: "zz-board-drag-check", name: "Drag rank check" };
    const cards = [["A1", "Alpha"], ["B1", "Beta"], ["A2", "Alpha"], ["B2", "Beta"], ["A3", "Alpha"], ["B3", "Beta"]]
        .map(([title, lane]) => ({ title, lane, status: "ready" }));
    const { base, url, ids } = await seedBoard(request, project, cards);
    const observer = await context.newPage();
    function board(tab) {
        return tab.getByRole("region", { name: `${project.name} Kanban board` });
    }
    const tile = (id) => board(page).locator(`[data-board-card="${id}"]`);
    const grouping = (tab) => tab.getByRole("button", { name: "Group by lane", exact: true });
    const flatOrder = (tab) => board(tab).getByRole("group", { name: "Ready", exact: true }).getByRole("link", { name: /^Open / });
    async function drag(fromId, toId, position, beforeCardId) {
        const from = tile(fromId);
        const to = tile(toId);
        await from.scrollIntoViewIfNeeded();
        await to.scrollIntoViewIfNeeded();
        const source = await from.boundingBox();
        const target = await to.boundingBox();
        expect(source).not.toBeNull();
        expect(target).not.toBeNull();
        await page.mouse.move(source.x + 4, source.y + 4);
        await page.mouse.down();
        try {
            const x = target.x + target.width / 2;
            const y = target.y + (position === "before" ? 5 : target.height - 5);
            await page.mouse.move(x, y, { steps: 12 });
            await page.mouse.move(x + 2, y);
            await expect(to).toHaveAttribute("data-reorder-position", position);
            const written = page.waitForResponse((response) =>
                response.url() === `${base}/cards/${fromId}/reorder` && response.request().method() === "POST");
            await page.mouse.up();
            const response = await written;
            expect(response.ok()).toBe(true);
            expect(response.request().postDataJSON().beforeCardId).toBe(beforeCardId);
        } finally {
            await page.mouse.up();
        }
    }
    try {
        await openOwnerBoard(page, url);
        await openOwnerBoard(observer, url);
        await openBoardOptions(observer);
        await grouping(observer).click();
        await expect(flatOrder(observer)).toHaveText(["A1", "B1", "A2", "B2", "A3", "B3"]);
        const search = page.getByRole("button", { name: "Search", exact: true });
        const filters = page.getByRole("search", { name: "Board search filters" });
        await search.click();
        await filters.getByText("More filters", { exact: true }).click();
        await filters.locator("summary").filter({ hasText: "Lanes" }).click();
        await filters.getByRole("checkbox", { name: "Alpha", exact: true }).check();
        await search.click();
        await expect(tile(ids[5])).toHaveCount(0);
        await drag(ids[0], ids[4], "after", ids[5]);
        await expect(flatOrder(observer)).toHaveText(["B1", "A2", "B2", "A3", "A1", "B3"]);

        await search.click();
        await filters.getByRole("button", { name: "Clear filters", exact: true }).click();
        await search.click();
        await openBoardOptions(page);
        await grouping(page).click();
        await expect(flatOrder(page)).toHaveText(["B1", "A2", "B2", "A3", "A1", "B3"]);
        await drag(ids[5], ids[1], "before", ids[1]);
        await expect(flatOrder(observer)).toHaveText(["B3", "B1", "A2", "B2", "A3", "A1"]);
        const saved = await request.get(`${base}/board`, { headers: ownerHeaders });
        expect(saved.ok()).toBe(true);
        const ordered = (await saved.json()).cards.sort((left, right) => left.rank - right.rank);
        expect(ordered.map(({ title, lane, status }) => ({ title, lane, status })))
            .toEqual([cards[5], cards[1], cards[2], cards[3], cards[4], cards[0]]);
    } finally {
        await observer.close();
    }
});

test("card details update live and a stale editor keeps its draft", async ({ page, context, request }) => {
    const title = "Edit card details across two tabs";
    const created = await request.post(cardsUrl, {
        headers: ownerHeaders,
        data: { title, lane: "Quality", description: "Original context", tags: ["pilot"] },
    });
    expect(created.status()).toBe(201);
    const card = await created.json();
    const observer = await context.newPage();

    async function openDetails(tab) {
        await openOwnerBoard(tab);
        await tab.getByRole("link", { name: project, exact: true }).click();
        await tab.getByRole("link", { name: "Open " + title, exact: true }).click();
        const panel = tab.getByRole("complementary", { name: "Card details: " + title });
        await expect(panel.getByText("Original context", { exact: true })).toBeVisible();
        await panel.getByRole("button", { name: "Edit details" }).click();
        return panel;
    }

    const [first, second] = await Promise.all([openDetails(page), openDetails(observer)]);
    const firstDraft = first.getByLabel("Description", { exact: true });
    await firstDraft.fill("Draft from the first tab");
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await first.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true);

    await second.getByLabel("Description", { exact: true }).fill("Context saved from the second tab");
    await second.getByRole("button", { name: "Save details" }).click();
    await expect(second.getByText("Context saved from the second tab", { exact: true })).toBeVisible();
    await expect(first.getByRole("alert").getByText("This card changed while you were editing.")).toBeVisible({ timeout: 4_000 });
    await expect(firstDraft).toHaveValue("Draft from the first tab");

    const stale = page.waitForResponse((response) => response.url().endsWith(`/cards/${card.id}/details`) && response.request().method() === "POST");
    await first.getByRole("button", { name: "Save details" }).click();
    expect((await stale).status()).toBe(409);
    await expect(firstDraft).toHaveValue("Draft from the first tab");
    await first.getByRole("button", { name: "Reload latest" }).click();
    await expect(firstDraft).toHaveValue("Context saved from the second tab");

    await firstDraft.fill("Reviewed context after reloading");
    await first.getByLabel("Tags, one per line").fill("pilot\nreviewed");
    await first.getByRole("button", { name: "Save details" }).click();
    await expect(first.getByText("Reviewed context after reloading", { exact: true })).toBeVisible();
    await expect(second.getByText("Reviewed context after reloading", { exact: true })).toBeVisible({ timeout: 4_000 });
    await expect(second.getByText("reviewed", { exact: true })).toBeVisible();
    await observer.close();
});

test("an ordinary comment appears in an open draft without creating attention", async ({ page, context, request }) => {
    const title = "Discuss a card while its details are open";
    const message = "I checked the **release notes**.\nThe board can proceed.";
    const created = await request.post(cardsUrl, {
        headers: ownerHeaders,
        data: { title, lane: "Quality", description: "Context before discussion" },
    });
    expect(created.status()).toBe(201);
    const card = await created.json();
    const observer = await context.newPage();

    async function openDetails(tab) {
        await openOwnerBoard(tab);
        await tab.getByRole("link", { name: project, exact: true }).click();
        await tab.getByRole("link", { name: "Open " + title, exact: true }).click();
        return tab.getByRole("complementary", { name: "Card details: " + title });
    }

    const [first, second] = await Promise.all([openDetails(page), openDetails(observer)]);
    const attention = page.getByRole("navigation", { name: "Nagare navigation" }).getByRole("button", { name: /^Needs you/ });
    const attentionLabel = await attention.getAttribute("aria-label");
    await first.getByRole("button", { name: "Edit details" }).click();
    const draft = first.getByLabel("Description", { exact: true });
    await draft.fill("Keep this draft when ordinary discussion arrives");

    await second.getByLabel("Comment", { exact: true }).fill(message);
    await second.getByRole("button", { name: "Add comment", exact: true }).click();
    await expect(second.getByText(/I checked the \*\*release notes\*\*/)).toBeVisible();
    await expect(first.getByText(/I checked the \*\*release notes\*\*/)).toBeVisible({ timeout: 4_000 });
    await expect(first.getByText("Version " + card.version, { exact: true })).toBeVisible();
    await expect(draft).toHaveValue("Keep this draft when ordinary discussion arrives");
    await expect(first.getByText("This card changed while you were editing.")).toHaveCount(0);
    await expect(attention).toHaveAttribute("aria-label", attentionLabel);

    await first.getByRole("button", { name: "Save details" }).click();
    await expect(first.getByText("Keep this draft when ordinary discussion arrives", { exact: true })).toBeVisible();
    await expect(second.getByText("Keep this draft when ordinary discussion arrives", { exact: true })).toBeVisible({ timeout: 4_000 });
    await observer.close();
});

test("archiving removes a card live and restoring returns its read-only history to the board", async ({ page, context, request }) => {
    const title = "Archive the reviewed handoff";
    const history = "This comment belongs to the completed work.";
    const created = await request.post(cardsUrl, {
        headers: ownerHeaders,
        data: { title, lane: "Quality", description: "Keep the decision history visible", tags: ["completed"] },
    });
    expect(created.status()).toBe(201);
    const card = await created.json();
    const done = await request.post(`${cardsUrl}/${card.id}/move`, {
        headers: ownerHeaders, data: { status: "done", expectedVersion: card.version },
    });
    expect(done.ok()).toBe(true);
    const comment = await request.post(`${cardsUrl}/${card.id}/comments`, {
        headers: ownerHeaders, data: { body: history, requestId: "archive-browser-history" },
    });
    expect(comment.status()).toBe(201);
    const observer = await context.newPage();

    async function openDoneCard(tab) {
        await openOwnerBoard(tab);
        await tab.getByRole("link", { name: project, exact: true }).click();
        const board = tab.getByRole("region", { name: `${project} Kanban board` });
        await board.getByRole("button", { name: "Expand Done" }).click();
        await board.getByRole("link", { name: "Open " + title, exact: true }).click();
        return tab.getByRole("complementary", { name: "Card details: " + title });
    }

    const [activeDetails, observedDetails] = await Promise.all([openDoneCard(page), openDoneCard(observer)]);
    await activeDetails.getByRole("button", { name: "Archive card", exact: true }).click();
    await page.getByRole("dialog", { name: "Archive card", exact: true })
        .getByRole("button", { name: "Confirm archive", exact: true }).click();
    await expect(observedDetails).toHaveCount(0, { timeout: 4_000 });
    await expect(observer.getByRole("link", { name: "Open " + title, exact: true })).toHaveCount(0);

    await openBoardOptions(page);
    await page.getByRole("link", { name: "Archive", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Archived cards", exact: true })).toBeVisible();
    await page.getByRole("link", { name: /Archive the reviewed handoff/ }).click();
    const archivedDetails = page.getByRole("complementary", { name: "Card details: " + title });
    await expect(archivedDetails.getByText("Keep the decision history visible", { exact: true })).toBeVisible();
    await expect(archivedDetails.getByText(history, { exact: true })).toBeVisible();
    for (const action of ["Edit details", "Move card", "Request attention", "Add comment", "Merge another card", "Split into cards", "Archive card"]) {
        await expect(archivedDetails.getByRole("button", { name: action, exact: true })).toHaveCount(0);
    }
    await archivedDetails.getByRole("button", { name: "Restore card", exact: true }).click();
    await expect(observer.getByRole("link", { name: "Open " + title, exact: true })).toBeVisible({ timeout: 4_000 });
    await expect(archivedDetails).toHaveCount(0);
    await observer.close();
});

test("a Markdown file can be previewed, edited, and imported onto a live board", async ({ page, context }) => {
    const observer = await context.newPage();
    await Promise.all([openOwnerBoard(page), openOwnerBoard(observer)]);
    for (const tab of [page, observer]) await tab.getByRole("link", { name: project, exact: true }).click();

    const first = "Explain the Markdown preview";
    const second = "Link the pilot checklist";
    const source = `# Documentation\n- [ ] ${first}\n- [x] Publish old help`;
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Import Markdown", exact: true }).click();
    const markdown = page.getByLabel("Markdown backlog", { exact: true });
    await page.getByLabel(/choose a Markdown file/i).setInputFiles({
        name: "backlog.md", mimeType: "text/markdown", buffer: Buffer.from(source),
    });
    await expect(markdown).toHaveValue(source);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await expect(observer.getByRole("link", { name: "Open " + first, exact: true })).toHaveCount(0);

    await markdown.fill(`${source}\n- ${second}`);
    const staleConfirm = page.getByRole("button", { name: "Import 1 card", exact: true });
    if (await staleConfirm.count()) await expect(staleConfirm).toBeDisabled();
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(page.getByText(second, { exact: true })).toBeVisible();
    const confirmed = page.waitForResponse((response) => response.url().endsWith("/imports/markdown") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Import 2 cards", exact: true }).click();
    expect((await confirmed).status()).toBe(201);

    const imported = observer.getByRole("group", { name: /^Documentation.* New$/ });
    await expect(imported.getByRole("link", { name: "Open " + first, exact: true })).toBeVisible({ timeout: 4_000 });
    await expect(imported.getByRole("link", { name: "Open " + second, exact: true })).toBeVisible({ timeout: 4_000 });
    await expect(observer.getByRole("link", { name: "Open Publish old help", exact: true })).toHaveCount(0);
    await observer.close();
});

test("relationship and checklist controls update card details and the compact board", async ({ page, request }) => {
    const make = async (title, lane) => {
        const response = await request.post(cardsUrl, { headers: ownerHeaders, data: { title, lane } });
        expect(response.status()).toBe(201);
        return response.json();
    };
    const parent = await make("Coordinate the browser release", "Planning");
    const prerequisite = await make("Provision a release environment", "Infrastructure");
    const child = await make("Validate the release environment", "Quality");
    await openOwnerBoard(page);
    await page.getByRole("link", { name: project, exact: true }).click();
    const tile = page.locator("article.board-card").filter({ has: page.getByRole("link", { name: `Open ${child.title}`, exact: true }) });
    await tile.getByRole("link").click();
    const details = page.getByRole("complementary", { name: `Card details: ${child.title}` });
    const link = details.getByRole("button", { name: "Link card" });
    await link.press("Enter");
    await details.getByRole("radio", { name: "Parent" }).check();
    await details.getByLabel("Related card", { exact: true }).selectOption(parent.id);
    await details.getByRole("button", { name: "Set parent", exact: true }).click();
    await expect(tile.getByText(parent.title, { exact: false })).toBeVisible();
    await expect(link).toBeFocused();
    await link.click();
    await details.getByLabel("Related card", { exact: true }).selectOption(prerequisite.id);
    await details.getByRole("button", { name: "Add prerequisite", exact: true }).click();
    await expect(tile.getByText(/Waiting on 1/)).toBeVisible();
    await expect(details.getByRole("button", { name: prerequisite.title, exact: true })).toBeVisible();

    await details.getByLabel("Add checklist item", { exact: true }).fill("Check the staging configuration");
    await details.getByRole("button", { name: "Add item", exact: true }).click();
    const checkbox = details.getByRole("checkbox", { name: "Check the staging configuration", exact: true });
    await expect(checkbox).not.toBeChecked();
    await checkbox.press("Space");
    await expect(checkbox).toBeChecked();
    await expect(tile.getByText("Checklist 1/1", { exact: true })).toBeVisible();
    await checkbox.press("Space");
    await expect(checkbox).not.toBeChecked();
    await expect(tile.getByText("Checklist 0/1", { exact: true })).toBeVisible();

    const done = await request.post(`${cardsUrl}/${prerequisite.id}/move`, {
        headers: ownerHeaders, data: { status: "done", expectedVersion: prerequisite.version },
    });
    expect(done.status()).toBe(200);
    await expect(tile.getByText("1 prerequisite done", { exact: true })).toBeVisible();
    await details.getByRole("button", { name: parent.title, exact: true }).press("Enter");
    const parentDetails = page.getByRole("complementary", { name: `Card details: ${parent.title}` });
    await expect(parentDetails.getByRole("button", { name: child.title, exact: true })).toBeVisible();
});

test("appearance follows the system, supports overrides, and survives a reload", async ({ page, request }) => {
    const lightCanvas = "rgb(243, 246, 247)";
    const darkCanvas = "rgb(16, 25, 30)";
    const cardTitle = "Check appearance with card details open";
    const created = await request.post(cardsUrl, {
        headers: ownerHeaders,
        data: { title: cardTitle, lane: "Quality" },
    });
    expect(created.status()).toBe(201);

    await page.emulateMedia({ colorScheme: "dark" });
    await openOwnerBoard(page);
    const canvas = page.locator("body");
    const logo = page.locator(".brand svg use");
    await expect(logo).toHaveAttribute("href", "/nagare-logo.svg#nagare-logo");
    await expect.poll(() => logo.evaluate((mark) => mark.getBBox().width)).toBe(64);
    await expect(canvas).toHaveCSS("background-color", darkCanvas);
    await page.getByRole("link", { name: project, exact: true }).click();
    await page.getByRole("link", { name: "Open " + cardTitle, exact: true }).click();
    const details = page.getByRole("complementary", { name: "Card details: " + cardTitle });
    const ownerMenu = page.getByLabel("Owner details", { exact: true });
    const appearance = page.getByRole("combobox", { name: "Appearance", exact: true });

    await ownerMenu.press("Enter");
    await page.keyboard.press("Tab");
    await expect(appearance).toBeFocused();
    await appearance.click({ trial: true });
    await expect(appearance).toHaveValue("system");
    await appearance.selectOption("light");
    await expect(canvas).toHaveCSS("background-color", lightCanvas);
    await expect(details).toBeVisible();
    await expect(details).toHaveCSS("background-color", "rgb(255, 255, 255)");

    await page.emulateMedia({ colorScheme: "light" });
    await appearance.selectOption("dark");
    await expect(canvas).toHaveCSS("background-color", darkCanvas);
    await expect(details).toBeVisible();
    await expect(details).toHaveCSS("background-color", "rgb(23, 35, 41)");
    const addCard = page.getByRole("button", { name: "Add card", exact: true });
    const contrast = () => addCard.evaluate((button) => {
        const style = getComputedStyle(button);
        const luminance = (color) => color.match(/\d+/g).slice(0, 3).map((value) => Number(value) / 255)
            .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
            .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
        const luminances = [luminance(style.color), luminance(style.backgroundColor)];
        return (Math.max(...luminances) + .05) / (Math.min(...luminances) + .05);
    });
    expect(await contrast()).toBeGreaterThanOrEqual(4.5);
    await addCard.hover();
    expect(await contrast()).toBeGreaterThanOrEqual(4.5);

    await page.emulateMedia({ colorScheme: "dark" });
    await page.emulateMedia({ colorScheme: "light" });
    await expect(canvas).toHaveCSS("background-color", darkCanvas);

    await page.setViewportSize({ width: 390, height: 800 });
    await page.reload();
    await expect(page.getByLabel("Owner token")).toBeVisible();
    await expect(canvas).toHaveCSS("background-color", darkCanvas);
    await signInOwner(page);
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Close card details" }).click();
    await ownerMenu.click();
    await expect(appearance).toHaveValue("dark");

    await appearance.selectOption("system");
    await expect(canvas).toHaveCSS("background-color", lightCanvas);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(canvas).toHaveCSS("background-color", darkCanvas);
});

test("appearance stays active on the page when browser storage is blocked", async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
            get() { throw new DOMException("Storage is unavailable", "SecurityError"); },
        });
    });
    await page.emulateMedia({ colorScheme: "light" });
    await openOwnerBoard(page);
    const ownerMenu = page.getByLabel("Owner details", { exact: true });
    const appearance = page.getByRole("combobox", { name: "Appearance", exact: true });
    const canvas = page.locator("body");
    await ownerMenu.click();
    await appearance.selectOption("dark");
    await expect(canvas).toHaveCSS("background-color", "rgb(16, 25, 30)");

    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByLabel("Owner token").fill(owner);
    await page.getByRole("button", { name: "Open Nagare" }).click();
    await ownerMenu.click();
    await expect(appearance).toHaveValue("dark");
    await expect(canvas).toHaveCSS("background-color", "rgb(16, 25, 30)");
});

test("the owner can issue, copy once, and revoke a token on its project board", async ({ page, context, request }) => {
    const first = { slug: "browser-token-board", name: "Token management board" };
    const second = { slug: "browser-other-token-board", name: "Other token management board" };
    const cardTitle = "Keep card details open while managing agent access";
    const label = "Claude Code browser test";
    for (const data of [first, second]) {
        const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data });
        expect(created.status()).toBe(201);
    }
    const created = await request.post(`${origin}/api/v1/projects/${first.slug}/cards`, {
        headers: ownerHeaders, data: { title: cardTitle, lane: "Quality" },
    });
    expect(created.status()).toBe(201);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });

    await openOwnerBoard(page);
    await page.getByRole("link", { name: first.name, exact: true }).click();
    await page.getByRole("link", { name: "Open " + cardTitle, exact: true }).click();
    const ownerMenu = page.getByLabel("Owner details", { exact: true });
    async function openTokens(name) {
        if (!(await ownerMenu.evaluate((summary) => summary.parentElement.open))) await ownerMenu.press("Enter");
        await page.getByRole("button", { name: "Agent tokens", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Agent tokens for " + name, exact: true });
        await expect(dialog).toBeVisible();
        return dialog;
    }

    const dialog = await openTokens(first.name);
    await expect(dialog.getByLabel("MCP URL", { exact: true })).toHaveValue(`${origin}/mcp`);
    await dialog.getByLabel("Label", { exact: true }).fill(label);
    await dialog.getByRole("button", { name: "Create token", exact: true }).click();
    const secret = dialog.getByLabel("Agent token", { exact: true });
    await expect(secret).toBeVisible();
    expect(await secret.evaluate((input) => /^nagare_agent_[0-9a-f]{64}$/.test(input.value))).toBe(true);
    const tokenId = dialog.getByText(/^Token #[1-9]\d*$/);
    await expect(tokenId).toBeVisible();
    const tokenIdLabel = await tokenId.textContent();
    const { id } = await created.json();
    const note = await request.post(`${origin}/api/v1/projects/${first.slug}/cards/${id}/comments`, {
        headers: { authorization: `Bearer ${await secret.inputValue()}` },
        data: { requestId: "browser-token-attribution", body: "An auditable change." },
    });
    expect(note.status()).toBe(201);
    await dialog.getByRole("button", { name: "Copy agent token", exact: true }).click();
    await expect.poll(() => secret.evaluate(async (input) => (await navigator.clipboard.readText()) === input.value)).toBe(true);
    await expect(dialog.getByText("Agent token copied.", { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 700 });
    expect(await dialog.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= window.innerWidth && bounds.bottom <= window.innerHeight;
    })).toBe(true);
    await dialog.getByRole("button", { name: "Close agent tokens", exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.getByRole("complementary", { name: "Card details: " + cardTitle })).toBeVisible();

    await page.getByRole("link", { name: second.name, exact: true }).click();
    const other = await openTokens(second.name);
    await expect(other.getByText(label, { exact: true })).toHaveCount(0);
    await other.getByRole("button", { name: "Close agent tokens", exact: true }).click();

    await page.getByRole("link", { name: first.name, exact: true }).click();
    const reopened = await openTokens(first.name);
    await expect(reopened.getByText(label, { exact: true })).toBeVisible();
    await expect(reopened.getByLabel("Agent token", { exact: true })).toHaveCount(0);
    page.once("dialog", (confirmation) => confirmation.accept());
    await reopened.getByRole("button", { name: "Revoke " + label, exact: true }).click();
    await expect(reopened.getByText("Revoked", { exact: true })).toBeVisible();
    await expect(reopened.getByText(tokenIdLabel, { exact: true })).toBeVisible();
    await reopened.getByRole("button", { name: "Close agent tokens", exact: true }).click();

    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools", exact: true }).click();
    const tools = page.getByRole("dialog", { name: first.name + " tools", exact: true });
    await tools.getByRole("button", { name: "Changes", exact: true }).click();
    const activity = tools.getByRole("listitem").filter({ hasText: "Comment added" });
    await expect(activity.getByText(`agent · ${tokenIdLabel}`, { exact: false })).toBeVisible();
});

test("the owner can restructure cards and lanes and browse project changes", async ({ page, request }) => {
    const boardProject = { slug: "browser-workflows", name: "Browser workflow check" };
    const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: boardProject });
    expect(created.status()).toBe(201);
    for (const [title, lane] of [["Draft the launch", "Planning"], ["Listen to feedback", "Engineering"], ["Schedule handoff", "Engineering"]]) {
        const card = await request.post(`${origin}/api/v1/projects/${boardProject.slug}/cards`, { headers: ownerHeaders, data: { title, lane } });
        expect(card.status()).toBe(201);
    }
    await openOwnerBoard(page);
    await page.getByRole("link", { name: boardProject.name, exact: true }).click();
    await page.getByRole("link", { name: "Open Draft the launch", exact: true }).click();
    const previous = page.getByRole("complementary", { name: "Card details: Draft the launch" });
    await previous.getByRole("button", { name: "Edit details", exact: true }).click();
    await previous.getByLabel("Title", { exact: true }).fill("Plan the release");
    await previous.getByLabel("Lane", { exact: true }).fill("Delivery");
    await previous.getByRole("button", { name: "Save details", exact: true }).click();

    const details = page.getByRole("complementary", { name: "Card details: Plan the release" });
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Expand card details", exact: true }).click();
    const workflows = details.getByRole("group", { name: "Card workflows", exact: true });
    const split = workflows.getByRole("button", { name: "Split into cards", exact: true });
    const merge = workflows.getByRole("button", { name: "Merge another card", exact: true });
    let mutations = 0;
    page.on("request", (sent) => {
        if (sent.method() === "POST" && /\/cards\/[^/]+\/(split|merge)$/.test(sent.url())) mutations++;
    });

    await expect(split).toBeInViewport({ ratio: 1 });
    await split.press("Enter");
    const splitDialog = page.getByRole("dialog", { name: "Split into cards", exact: true });
    const childTitle = splitDialog.getByRole("group", { name: "New child 1" }).getByLabel("Title", { exact: true });
    await childTitle.fill("Confirm release time");
    await expect(splitDialog.getByRole("list", { name: "Proposed cards", exact: true })).toHaveText("Confirm release time");
    await childTitle.press("Enter");
    await expect(splitDialog).toBeVisible();
    await childTitle.press("Escape");
    await expect(splitDialog).toHaveCount(0);
    await expect(split).toBeFocused();
    expect(mutations).toBe(0);
    await split.press("Enter");
    await expect(childTitle).toHaveValue("Confirm release time");
    await splitDialog.getByRole("button", { name: "Split into 1 card", exact: true }).click();
    await expect(splitDialog).toHaveCount(0);
    await details.getByRole("button", { name: "Restore side pane", exact: true }).click();
    await expect(page.getByRole("link", { name: "Open Confirm release time", exact: true })).toBeVisible();
    await merge.click();
    const mergeDialog = page.getByRole("dialog", { name: "Merge cards", exact: true });
    await mergeDialog.getByRole("combobox", { name: "Card to merge", exact: true }).selectOption({ label: "Listen to feedback" });
    const combined = mergeDialog.getByRole("textbox", { name: "Replacement description (optional)", exact: true });
    await combined.fill("Include the feedback in the release plan.");
    await expect(mergeDialog.locator(".card-workflow-review")).toContainText("Merge Listen to feedback into Plan the release.");
    await page.setViewportSize({ width: 390, height: 700 });
    await combined.click();
    await expect(combined).toBeFocused();
    await combined.press("Escape");
    await expect(mergeDialog).toHaveCount(0);
    await expect(merge).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(mutations).toBe(1);
    await merge.press("Enter");
    await expect(combined).toHaveValue("Include the feedback in the release plan.");
    await mergeDialog.getByRole("button", { name: "Merge cards", exact: true }).click();
    await expect(page.getByRole("link", { name: "Open Listen to feedback", exact: true })).toHaveCount(0);

    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Browser workflow check tools" });
    await expect(dialog.getByText("Active cards", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Browse recent changes" })).toHaveCount(0);
    const navigation = dialog.getByRole("navigation", { name: "Project tools" });
    await expect(navigation.getByRole("button", { name: "Search", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close project tools", exact: true }).click();
    const search = page.getByRole("button", { name: "Search", exact: true });
    await search.click();
    const searchPanel = page.getByRole("search", { name: "Board search filters" });
    await searchPanel.getByRole("searchbox", { name: "Title", exact: true }).fill("release time");
    await page.getByRole("link", { name: "Open Confirm release time", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Card details: Confirm release time" })).toBeVisible();
    await searchPanel.getByRole("button", { name: "Clear filters", exact: true }).click();
    await search.click();

    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools", exact: true }).click();
    await navigation.getByRole("button", { name: "Lanes", exact: true }).click();
    const laneList = dialog.getByRole("list", { name: "Lane order" });
    const laneNames = laneList.locator(".lane-row-name");
    const engineering = laneList.locator('[data-lane="Engineering"]');
    const delivery = laneList.locator('[data-lane="Delivery"]');
    await expect(laneNames).toHaveText(["Delivery", "Engineering"]);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const dragEngineeringAboveDelivery = async () => {
        const grip = engineering.locator(".lane-drag-handle");
        await expect(engineering).not.toHaveAttribute("data-dragged");
        await grip.hover();
        const handle = await grip.boundingBox();
        const target = await delivery.boundingBox();
        await page.mouse.down();
        await page.mouse.move(handle.x + handle.width / 2, target.y + target.height / 4, { steps: 8 });
        await expect(engineering).toHaveAttribute("data-dragged", "true");
        await expect(delivery).toHaveAttribute("data-drop", "before");
    };
    await dragEngineeringAboveDelivery();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await expect(delivery).not.toHaveAttribute("data-drop");
    await expect(laneNames).toHaveText(["Delivery", "Engineering"]);
    const reorderRequested = Promise.withResolvers();
    const finishReorder = Promise.withResolvers();
    await page.route("**/lanes/reorder", async (route) => {
        reorderRequested.resolve();
        await finishReorder.promise;
        await route.continue();
    }, { times: 1 });
    try {
        await dragEngineeringAboveDelivery();
        await page.mouse.up();
        await reorderRequested.promise;
        await expect(delivery).not.toHaveAttribute("data-drop");
        await expect(engineering).toHaveAttribute("data-dragged", "true");
        await expect(laneNames).toHaveText(["Delivery", "Engineering"]);
        const target = await delivery.boundingBox();
        expect((await engineering.boundingBox()).y).toBeLessThan(target.y + target.height / 2);
    } finally {
        finishReorder.resolve();
    }
    await expect(laneNames).toHaveText(["Engineering", "Delivery"]);

    const moveDown = engineering.getByRole("button", { name: "Move Engineering down", exact: true });
    await moveDown.focus();
    await page.keyboard.press("Enter");
    await expect(laneNames).toHaveText(["Delivery", "Engineering"]);
    await expect(engineering.getByRole("button", { name: /Move Engineering (up|down)/ }).and(page.locator(":focus"))).toHaveCount(1);
    await engineering.getByRole("button", { name: "Move Engineering up", exact: true }).click();
    await expect(laneNames).toHaveText(["Engineering", "Delivery"]);

    await page.setViewportSize({ width: 390, height: 700 });
    const timingName = "Timing" + "x".repeat(74);
    await dialog.getByRole("button", { name: "Split Delivery", exact: true }).click();
    await dialog.getByRole("textbox", { name: "New lane", exact: true }).fill(timingName);
    await dialog.getByRole("checkbox", { name: "Confirm release time", exact: true }).check();
    await expect(dialog.getByRole("checkbox", { name: "Plan the release", exact: true })).not.toBeChecked();
    expect(await laneList.evaluate((list) => list.scrollWidth <= list.clientWidth)).toBe(true);
    await dialog.getByRole("button", { name: "Split lane", exact: true }).click();
    await expect(laneNames).toHaveText(["Engineering", "Delivery", timingName]);

    await engineering.getByRole("button", { name: "Merge into Engineering", exact: true }).click();
    const timing = laneList.locator(`[data-lane="${timingName}"]`);
    await timing.getByRole("checkbox").check();
    await expect(laneNames).toHaveText(["Engineering", "Delivery", timingName]);
    const confirmMerge = dialog.getByRole("button", { name: "Confirm merge", exact: true });
    expect(await dialog.locator(".project-tools-body").evaluate((body) => body.scrollWidth <= body.clientWidth)).toBe(true);

    const newCard = await request.post(`${origin}/api/v1/projects/${boardProject.slug}/cards`, {
        headers: ownerHeaders,
        data: { title: "Concurrent work in Engineering", lane: "Engineering" },
    });
    expect(newCard.status()).toBe(201);
    await confirmMerge.click();
    await expect(dialog.getByRole("alert")).toContainText("The project changed");
    await expect(timing.getByRole("checkbox")).toBeChecked();
    await dialog.getByRole("button", { name: "Reload lanes", exact: true }).click();
    await expect(timing.getByRole("checkbox")).toBeChecked();
    await confirmMerge.click();
    await expect(laneNames).toHaveText(["Engineering", "Delivery"]);
    const cardsAfterMerge = await request.get(`${origin}/api/v1/projects/${boardProject.slug}/cards`, { headers: ownerHeaders });
    const { cards: updatedCards } = await cardsAfterMerge.json();
    expect(updatedCards.find((card) => card.title === "Confirm release time").lane).toBe("Engineering");
    expect(updatedCards.find((card) => card.title === "Plan the release").lane).toBe("Delivery");
    await page.setViewportSize({ width: 1280, height: 800 });
    await navigation.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(dialog.getByText(`Delivery → ${timingName} (1 card)`, { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Close project tools", exact: true }).click();
    await expect(page.getByRole("complementary", { name: "Card details: Confirm release time" })).toBeVisible();
});

test("board search combines card ID, text, multiple selections, flags, and relative time", async ({ page, request }) => {
    const board = { slug: "browser-board-search", name: "Board search check" };
    const projectUrl = `${origin}/api/v1/projects/${board.slug}`;
    const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board });
    expect(created.status()).toBe(201);
    const rolledOut = { title: "Release handbook", lane: "Delivery", status: "ready", description: "Customer rollout", tags: ["urgent", "docs"] };
    const reviewed = { title: "Release guide", lane: "Design", status: "accepted", description: "Customer rollout", tags: ["urgent", "docs-v2"] };
    const imported = await request.post(projectUrl + "/imports/structured", {
        headers: ownerHeaders,
        data: { requestId: "browser-board-search", cards: [
            { ...rolledOut, ref: "handbook" },
            { ...reviewed, ref: "guide" },
            { ...rolledOut, ref: "draft", title: "Release checklist", description: "Internal cleanup" },
            { ...rolledOut, ref: "other", title: "Partner handbook", description: "Release customer rollout" },
            { ...rolledOut, ref: "finished", title: "Release archive", lane: "Operations", status: "done" },
        ] },
    });
    expect(imported.status()).toBe(201);
    const { cardIds: [first, second] } = await imported.json();
    const credential = await request.post(`${projectUrl}/agent-tokens`, {
        headers: ownerHeaders,
        data: { label: "Board search checks" },
    });
    expect(credential.status()).toBe(201);
    const { token } = await credential.json();
    for (const [id, blocking] of [[first, true], [second, false]]) {
        const response = await request.post(`${projectUrl}/cards/${id}/attention`, {
            headers: { Authorization: `Bearer ${token}` },
            data: { expectedVersion: 1, question: "Can you confirm the schedule?", blocking },
        });
        expect(response.status()).toBe(200);
    }

    await openOwnerBoard(page, `${origin}/boards/${board.slug}`);
    const cardLink = (title) => page.getByRole("link", { name: `Open ${title}`, exact: true });
    const handbook = cardLink(rolledOut.title);
    const guide = cardLink(reviewed.title);
    await handbook.click();
    const details = page.getByRole("complementary", { name: `Card details: ${rolledOut.title}` });
    const focus = details.getByRole("button", { name: "Focus", exact: true });
    await expect(focus).toHaveAttribute("aria-pressed", "false");
    await focus.click();
    await expect(focus).toHaveAttribute("aria-pressed", "true");
    const tile = page.locator(".board-card").filter({ has: handbook });
    await expect(tile.getByText("Focus", { exact: true })).toBeVisible();
    await expect(tile.getByText("Blocked", { exact: true })).toBeVisible();
    await page.reload();
    await signInOwner(page);
    await expect(focus).toHaveAttribute("aria-pressed", "true");
    await details.getByRole("button", { name: "Close card details", exact: true }).click();

    const toggle = page.getByRole("button", { name: "Search", exact: true });
    await toggle.click();
    const panel = page.getByRole("search", { name: "Board search filters" });
    const idFilter = panel.getByRole("searchbox", { name: "Card ID", exact: true });
    const titleFilter = panel.getByRole("searchbox", { name: "Title", exact: true });
    const clearFilters = panel.getByRole("button", { name: "Clear filters", exact: true });
    await idFilter.fill(`#${first}`);
    await expect(handbook).toBeVisible();
    await expect(guide).toHaveCount(0);
    await titleFilter.fill("guide");
    await expect(page.getByRole("status").filter({ hasText: "No matching cards" })).toBeVisible();
    await clearFilters.click();
    await expect(idFilter).toHaveValue("");
    await expect(guide).toBeVisible();

    const choices = async (label) => {
        const summary = panel.locator("summary").filter({ hasText: label });
        await summary.click();
        return panel.getByRole("group", { name: label, exact: true });
    };
    await titleFilter.fill("release");
    await panel.getByText("More filters", { exact: true }).click();
    await panel.getByRole("searchbox", { name: "Description", exact: true }).fill("CUSTOMER rollout");
    await expect(cardLink("Release checklist")).toHaveCount(0);
    await expect(cardLink("Partner handbook")).toHaveCount(0);
    await expect(cardLink("Release archive")).toBeVisible();

    const statuses = await choices("Statuses");
    await statuses.getByRole("checkbox", { name: "Ready", exact: true }).check();
    await statuses.getByRole("checkbox", { name: "Accepted", exact: true }).check();
    await expect(cardLink("Release archive")).toHaveCount(0);
    await expect(guide).toBeVisible();
    const lanes = await choices("Lanes");
    await lanes.getByRole("checkbox", { name: "Design", exact: true }).check();
    await expect(handbook).toHaveCount(0);
    await lanes.getByRole("checkbox", { name: "Delivery", exact: true }).check();
    await expect(handbook).toBeVisible();
    await expect(guide).toBeVisible();

    const tags = await choices("Tags");
    const urgent = tags.getByRole("checkbox", { name: "urgent", exact: true });
    const docs = tags.getByRole("checkbox", { name: "docs", exact: true });
    const docsV2 = tags.getByRole("checkbox", { name: "docs-v2", exact: true });
    await urgent.check();
    await expect(handbook).toBeVisible();
    await expect(guide).toBeVisible();
    await docs.check();
    await expect(handbook).toBeVisible();
    await expect(guide).toHaveCount(0);
    await docsV2.check();
    await expect(handbook).toHaveCount(0);
    await expect(guide).toHaveCount(0);
    await docs.uncheck();
    await expect(handbook).toHaveCount(0);
    await expect(guide).toBeVisible();
    await urgent.uncheck();
    await docsV2.uncheck();
    await expect(handbook).toBeVisible();
    await expect(guide).toBeVisible();
    const flags = await choices("Flags");
    await flags.getByRole("checkbox", { name: "Requires attention", exact: true }).check();
    await expect(guide).toHaveCount(0);
    await flags.getByRole("checkbox", { name: "Focus", exact: true }).check();
    await expect(handbook).toBeVisible();

    await page.clock.setFixedTime(new Date(Date.now() + 2 * 60 * 60 * 1_000));
    const noMatches = page.getByRole("status").filter({ hasText: "No matching cards" });
    const inactivity = panel.getByRole("spinbutton", { name: "Not changed in the last", exact: true });
    const inactivityUnit = panel.getByRole("combobox", { name: "Time unit for inactivity", exact: true });
    await inactivityUnit.selectOption("hours");
    await inactivity.fill("3");
    await expect(noMatches).toBeVisible();
    await inactivity.fill("1");
    await expect(handbook).toBeVisible();
    const amount = panel.getByRole("spinbutton", { name: "Changed in the last", exact: true });
    await amount.fill("1");
    await expect(noMatches).toBeVisible();
    const unit = panel.getByRole("combobox", { name: "Time unit for recent changes", exact: true });
    await unit.selectOption("hours");
    await amount.fill("3");
    await expect(handbook).toBeVisible();
    await inactivity.fill("3");
    await expect(noMatches).toBeVisible();
    await inactivity.fill("1");
    await unit.selectOption("days");
    await amount.fill("1");
    await expect(handbook).toBeVisible();
    await amount.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(handbook).toBeVisible();

    await openBoardOptions(page);
    await page.getByRole("button", { name: "Group by lane" }).click();
    await expect(handbook).toBeVisible();
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Group by lane" }).click();
    await page.getByRole("link", { name: "Delivery", exact: true }).click();
    await expect(handbook).toBeVisible();
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(handbook).toBeVisible();
    await handbook.click();
    await focus.click();
    await expect(focus).toHaveAttribute("aria-pressed", "false");
    await details.getByRole("button", { name: "Close card details", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "No matching cards" })).toBeVisible();
    await toggle.click();
    await clearFilters.click();
    await expect(handbook).toBeVisible();
    await expect(cardLink("Release checklist")).toBeVisible();
    await expect(tile.getByText("Focus", { exact: true })).toHaveCount(0);
    await expect(guide).toHaveCount(0);

    await page.setViewportSize({ width: 320, height: 520 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Add card", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Project tools", exact: true })).toHaveCount(0);
    await expect(idFilter).toBeInViewport({ ratio: 1 });
    await expect(clearFilters).toBeInViewport({ ratio: 1 });
    await page.locator("html").evaluate((root) => { root.style.fontSize = "200%"; });
    for (const field of [titleFilter, idFilter]) {
        await expect(field).toBeInViewport({ ratio: 1 });
        expect((await field.boundingBox()).width).toBeGreaterThan(80);
    }
    await page.locator("html").evaluate((root) => { root.style.removeProperty("font-size"); });
    await titleFilter.fill("handbook");
    await expect(handbook).toBeInViewport({ ratio: 1 });
    await panel.getByText("More filters", { exact: true }).click();
    await expect(handbook).toBeInViewport({ ratio: 1 });
    await titleFilter.press("Escape");
    await expect(toggle).toBeFocused();
    await expect(handbook).toBeVisible();
    await expect(cardLink("Release checklist")).toHaveCount(0);
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(toggle).toBeFocused();
    await expect(cardLink("Release checklist")).toBeVisible();

    await page.setViewportSize({ width: 390, height: 450 });
    await toggle.click();
    await page.getByRole("button", { name: "Add card", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Card title", exact: true })).toBeVisible();
    expect(await page.locator(".board-scroll").evaluate((scroll) => scroll.clientHeight)).toBeGreaterThan(40);
});

test("touch dragging scrolls a long lane list and can drop at the end", async ({ page, context, request }) => {
    const board = { slug: "browser-touch-lanes", name: "Touch lanes board" };
    const response = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board });
    expect(response.status()).toBe(201);
    const lanes = Array.from({ length: 20 }, (_, index) => `Lane ${String(index + 1).padStart(2, "0")}`);
    const imported = await request.post(`${origin}/api/v1/projects/${board.slug}/imports/structured`, {
        headers: ownerHeaders,
        data: {
            requestId: "browser-touch-lanes",
            cards: lanes.map((lane, index) => ({ ref: `touch-lane-${index}`, title: `Card for ${lane}`, lane })),
        },
    });
    expect(imported.status()).toBe(201);
    await page.setViewportSize({ width: 390, height: 660 });
    await openOwnerBoard(page, `${origin}/boards/${board.slug}`);
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Project tools", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `${board.name} tools` });
    await dialog.getByRole("button", { name: "Lanes", exact: true }).click();
    const names = dialog.getByRole("list", { name: "Lane order" }).locator(".lane-row-name");
    await expect(names).toHaveText(lanes);

    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    const scroller = dialog.locator(".project-tools-body");
    const max = await scroller.evaluate((body) => body.scrollHeight - body.clientHeight);
    expect(max).toBeGreaterThan(200);
    const bounds = await scroller.boundingBox();
    const handle = await dialog.locator(".lane-drag-handle").first().boundingBox();
    const x = handle.x + handle.width / 2;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: handle.y + handle.height / 2 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: bounds.y + bounds.height - 2 }] });
    await expect(dialog.locator('[data-lane="Lane 20"]')).toHaveAttribute("data-drop", "after");
    await expect.poll(() => scroller.evaluate((body) => body.scrollTop)).toBe(max);
    expect(await scroller.evaluate((body) => body.scrollHeight - body.clientHeight)).toBe(max);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(names).toHaveText([...lanes.slice(1), lanes[0]]);
});

test("the owner imports structured cards and downloads their project at laptop width", async ({ page }) => {
    const title = "Portable board import";
    await openOwnerBoard(page);
    await page.getByRole("navigation", { name: "Nagare navigation" }).getByRole("link", { name: project, exact: true }).click();
    await openBoardOptions(page);
    await page.getByRole("button", { name: "Import JSON", exact: true }).click();
    const document = { cards: [{
        ref: "portable-board-import", title, lane: "Transfer", status: "ready",
        externalId: "test:portable-board", description: "Preserved from JSON.", tags: ["transfer"],
        checklist: [{ text: "Parent checklist", children: [{ text: "Nested checklist", checked: true }] }],
    }] };
    await page.getByLabel("Or paste JSON with a cards array").fill(JSON.stringify(document));
    await page.getByRole("button", { name: "Preview JSON" }).click();
    await expect(page.getByRole("list", { name: "JSON import candidates" })).toContainText("Ready");
    await page.getByRole("button", { name: "Import 1 card" }).click();
    await page.getByRole("link", { name: `Open ${title}`, exact: true }).click();
    const details = page.getByRole("complementary", { name: `Card details: ${title}` });
    await expect(details.getByText("Preserved from JSON.")).toBeVisible();
    await expect(details.getByRole("checkbox", { name: "Nested checklist" })).toBeChecked();
    await expect(details.getByText(/External ID: test:portable-board/)).toBeVisible();

    await details.getByRole("button", { name: "Close card details" }).click();
    await openBoardOptions(page);
    const [download, exportResponse] = await Promise.all([
        page.waitForEvent("download", { timeout: 5000 }),
        page.waitForResponse((response) => response.url().endsWith("/export"), { timeout: 5000 }),
        page.getByRole("button", { name: "Export JSON" }).click(),
    ]);
    expect(exportResponse.status()).toBe(200);
    expect(download.suggestedFilename()).toBe(`${project}-export.json`);
    const exported = JSON.parse(await readFile(await download.path(), "utf8"));
    expect(exported.cards.find((card) => card.externalId === "test:portable-board").checklist[1].depth).toBe(1);

    await page.getByRole("link", { name: `Open ${title}`, exact: true }).click();
    await details.getByRole("button", { name: "Archive card", exact: true }).click();
    await page.getByRole("dialog", { name: "Archive card", exact: true })
        .getByRole("button", { name: "Confirm archive", exact: true }).click();
    await openBoardOptions(page);
    await page.getByRole("link", { name: "Archive", exact: true }).click();
    await page.getByRole("link", { name: `Open archived ${title}` }).click();
    await page.getByRole("button", { name: "Restore card" }).click();
    await expect(page.getByRole("link", { name: `Open archived ${title}` })).toHaveCount(0);
});

test("optional relationship lines track live moves, collapsed piles and board layout", async ({ page, request }) => {
    const board = { slug: "browser-lines", name: "Release planning" };
    const base = `${origin}/api/v1/projects/${board.slug}`;
    const created = await request.post(`${origin}/api/v1/projects`, { headers: ownerHeaders, data: board });
    expect(created.status()).toBe(201);
    const cards = [
        { ref: "plan", title: "Plan the release", lane: "Delivery", status: "new" },
        { ref: "review", title: "Review migration notes", lane: "Delivery", status: "accepted" },
        { ref: "setup", title: "Provision staging", lane: "Infrastructure", status: "ready" },
        { ref: "verify", title: "Verify the release candidate", lane: "Delivery", status: "ready", parentRef: "plan",
            prerequisites: [{ ref: "setup" }, { ref: "review", blocking: false }] },
        ...Array.from({ length: 12 }, (_, i) => ({
            ref: "check-" + i, title: "Check migration on staging environment " + (i + 1), lane: "Delivery", status: "ready",
        })),
    ];
    const imported = await request.post(`${base}/imports/structured`, {
        headers: ownerHeaders, data: { requestId: "browser-lines", cards },
    });
    expect(imported.status()).toBe(201);
    const { cardIds: [plan, review, setup, verify] } = await imported.json();
    const open = async () => {
        await openOwnerBoard(page);
        await page.getByRole("link", { name: board.name, exact: true }).click();
    };
    await open();
    for (const status of ["On hold", "Done"]) {
        const collapsed = page.getByRole("button", { name: `Expand ${status}`, exact: true });
        await expect(collapsed.getByText(status, { exact: true })).toHaveCSS("writing-mode", "vertical-rl");
        await expect(collapsed.locator("strong")).toHaveCSS("writing-mode", "horizontal-tb");
        await expect(collapsed.locator("..")).toHaveCSS("width", "48px");
    }
    const toggle = page.getByRole("button", { name: "Relationship lines" });
    const lines = page.locator("svg.relationship-lines");
    const path = (kind, from) => lines.locator(`path[data-kind="${kind}"][data-from="${from}"][data-to="${verify}"][d]`);
    await openBoardOptions(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(lines).toHaveCount(0);
    await toggle.press("Space");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(lines.locator("path[data-from][d]")).toHaveCount(3);
    await expect(path("parent", plan)).toHaveCount(1);
    await expect(path("advisory", review)).toHaveCount(1);
    const blocking = path("blocking", setup);
    await expect(blocking).toHaveCount(1);
    await expect(lines).toHaveCSS("pointer-events", "none");
    const aligned = () => blocking.evaluate((path) => {
        const { left, top } = path.ownerSVGElement.getBoundingClientRect();
        return [path.dataset.from, path.dataset.to].every((id, i) => {
            const rect = document.querySelector(`[data-board-card="${id}"]`).getBoundingClientRect();
            const p = path.getPointAtLength(i * path.getTotalLength());
            return Math.min(Math.abs(p.x + left - rect.left), Math.abs(p.x + left - rect.right)) < 1
                && p.y + top > rect.top && p.y + top < rect.bottom;
        });
    });
    await expect.poll(aligned).toBe(true);
    await page.getByRole("link", { name: "Open Verify the release candidate" }).click();
    await expect(page.getByRole("complementary", { name: "Card details: Verify the release candidate" })).toBeVisible();
    await page.getByRole("button", { name: /^Infrastructure/ }).click();
    await expect(blocking).toHaveCount(0);
    await page.getByRole("button", { name: /^Infrastructure/ }).click();
    await expect.poll(aligned).toBe(true);
    const before = await blocking.getAttribute("d");
    const snapshot = await request.get(`${base}/cards`, { headers: ownerHeaders });
    const source = (await snapshot.json()).cards.find((card) => card.id === setup);
    const moved = await request.post(`${base}/cards/${setup}/move`, {
        headers: ownerHeaders, data: { status: "done", expectedVersion: source.version },
    });
    expect(moved.status()).toBe(200);
    await expect(blocking).toHaveCount(0, { timeout: 4_000 });
    await page.getByRole("button", { name: "Close card details" }).click();
    await page.getByRole("button", { name: "Expand Done" }).click();
    await expect(blocking).toHaveCount(1);
    await expect(blocking).not.toHaveAttribute("d", before);
    await expect.poll(aligned).toBe(true);
    await page.setViewportSize({ width: 1760, height: 900 });
    await expect.poll(aligned).toBe(true);
    await open();
    await openBoardOptions(page);
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(path("parent", plan)).toHaveCount(1);
    await page.setViewportSize({ width: 390, height: 750 });
    await expect(page.getByRole("link", { name: "Open Verify the release candidate" })).toBeVisible();
    await expect(lines.locator("path[data-from][d]")).toHaveCount(0);
    await openBoardOptions(page);
    await toggle.click();
    await expect(lines).toHaveCount(0);
});

test("narrow card forms keep keyboard focus through failed creates and slow link saves", async ({ page, request }) => {
    const target = await request.post(cardsUrl, { headers: ownerHeaders, data: { title: "Check staging", lane: "Quality" } });
    expect(target.status()).toBe(201);
    const { id } = await target.json();
    await openOwnerBoard(page);
    await page.getByRole("link", { name: project, exact: true }).click();
    const toolbar = page.locator(".board-toolbar");
    const summaryGap = () => toolbar.evaluate((header) => {
        const title = header.querySelector(".board-title-row").getBoundingClientRect();
        const summary = header.querySelector(".board-summary").getBoundingClientRect();
        return summary.top - title.bottom;
    });
    expect(await summaryGap()).toBeGreaterThanOrEqual(6);
    await page.setViewportSize({ width: 320, height: 740 });
    expect(await summaryGap()).toBeGreaterThanOrEqual(6);
    const add = page.getByRole("button", { name: "Add card", exact: true });
    await expect(add).toBeInViewport({ ratio: 1 });
    expect(await page.locator(".toolbar-actions").evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true);
    await add.press("Enter");
    const create = page.getByRole("form", { name: "New card" });
    const title = create.getByLabel("Card title");
    await expect(title).toBeFocused();
    await title.fill("Verify mobile layout");
    await create.getByLabel("Lane", { exact: true }).fill("Quality");
    const fits = element => element.scrollWidth <= element.clientWidth;
    expect(await create.evaluate(fits)).toBe(true);
    await page.route(cardsUrl, route => route.fulfill({ status: 400, json: { message: "Invalid card" } }), { times: 1 });
    const submit = create.getByRole("button", { name: "Create card" });
    await submit.press("Enter");
    await expect(page.getByRole("alert").first()).toBeVisible();
    await expect(submit).toBeFocused();
    await submit.press("Enter");
    const details = page.getByRole("complementary", { name: "Card details: Verify mobile layout" });
    const dialog = page.getByRole("dialog", { name: "Verify mobile layout" });
    const detailsHeading = details.getByRole("heading", { name: "Verify mobile layout" });
    await expect(dialog).toBeVisible();
    await expect(detailsHeading).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest(".board-main"))).toBe(false);
    await page.route("**/cards/*/move", route => route.fulfill({ status: 409, json: { detail: "This card changed." } }), { times: 1 });
    const move = details.getByRole("button", { name: "Move card", exact: true });
    await move.press("Enter");
    const moveForm = details.getByRole("form", { name: "Move card", exact: true });
    await expect(moveForm.getByRole("combobox", { name: "Status", exact: true })).toBeFocused();
    const applyMove = moveForm.getByRole("button", { name: "Apply move", exact: true });
    await applyMove.press("Enter");
    await expect(dialog.getByRole("alert")).toHaveText("This card changed.");
    await expect(applyMove).toBeFocused();
    await dialog.getByRole("button", { name: "Dismiss" }).click();
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    await moveForm.getByRole("button", { name: "Cancel move", exact: true }).click();
    const link = details.getByRole("button", { name: "Link card" });
    await link.press("Enter");
    const advisory = details.getByRole("radio", { name: "Advisory" });
    await advisory.check();
    await advisory.press("Escape");
    await expect(link).toBeFocused();
    await link.press("Enter");
    await expect(details.getByRole("radio", { name: "Blocking" })).toBeChecked();
    const picker = details.getByLabel("Related card");
    await picker.selectOption(id);
    expect(await details.evaluate(fits)).toBe(true);
    const pending = Promise.withResolvers();
    await page.route("**/relationships", async route => {
        await pending.promise;
        await route.continue();
    });
    try {
        await details.getByRole("button", { name: "Add prerequisite" }).click();
        await expect(picker).toBeDisabled();
        await expect(details.getByRole("radio", { name: "Parent" })).toBeDisabled();
        await details.getByLabel("Comment", { exact: true }).fill("Continue typing");
    } finally {
        pending.resolve();
    }
    await expect(link).toBeVisible();
    await expect(details.getByLabel("Comment", { exact: true })).toBeFocused();
    await expect(details.getByRole("button", { name: "Check staging", exact: true })).toBeVisible();
    await detailsHeading.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Verify mobile layout", exact: true })).toBeFocused();
});
