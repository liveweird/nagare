import { expect, test } from "@playwright/test";

const origin = "http://127.0.0.1:8080";
const project = process.env.NAGARE_AGENT_PROJECT;
const owner = process.env.NAGARE_OWNER_TOKEN;
const agent = process.env.NAGARE_AGENT_TOKEN;
const title = "Check laptop handoff from an agent";
const question = "Can the release use the existing configuration?";
const answer = "Yes, use the existing configuration.";

test.use({ viewport: { width: 1280, height: 800 } });

test("the board picks up a new agent question and the owner answers it", async ({ page, request }) => {
    const shell = await page.goto(origin);
    expect(shell.headers()["x-frame-options"]).toBe("DENY");
    await page.getByLabel("Owner token").fill(owner);
    await page.getByRole("button", { name: "Open Nagare" }).click();

    const navigation = page.getByRole("navigation", { name: "Nagare navigation" });
    await navigation.getByRole("button", { name: /Needs you/ }).click();
    await expect(page.getByRole("heading", { name: "Needs you" })).toBeVisible();

    const cardUrl = origin + "/api/v1/projects/" + project + "/cards";
    const headers = { Authorization: "Bearer " + agent };
    const created = await request.post(cardUrl, { headers, data: { title, lane: "Quality" } });
    expect(created.status()).toBe(201);
    const card = await created.json();
    const requested = await request.post(cardUrl + "/" + card.id + "/attention", {
        headers,
        data: { question, blocking: true, expectedVersion: card.version },
    });
    expect(requested.status()).toBe(200);

    await expect(page.getByText(question, { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: title, exact: true }).click();
    const details = page.getByRole("complementary", { name: "Card details: " + title });
    await expect(details.getByText(question)).toBeVisible();
    await details.getByLabel("Your answer").fill(answer);
    await details.getByRole("button", { name: "Answer and resolve" }).click();
    await expect(details.getByText(answer)).toBeVisible();
    await details.getByRole("button", { name: "Close card details" }).click();

    const board = page.getByRole("region", { name: /Kanban board/ });
    const frame = await board.boundingBox();
    expect(frame).not.toBeNull();
    for (const status of ["Ready", "In progress", "Releasing"]) {
        const header = await board.getByRole("heading", { name: new RegExp("^" + status + "$", "i") }).boundingBox();
        expect(header).not.toBeNull();
        expect(header.x).toBeGreaterThanOrEqual(frame.x);
        expect(header.x + header.width).toBeLessThanOrEqual(frame.x + frame.width);
    }

    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("combobox", { name: "Status", exact: true }).selectOption("new");
    await board.getByRole("button", { name: "Open " + title }).click();
    await expect(details.getByText(answer)).toBeVisible();

    for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(details.getByText(answer)).toBeVisible();
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
        expect(fits, "the page should fit at width " + width).toBe(true);
    }
});
