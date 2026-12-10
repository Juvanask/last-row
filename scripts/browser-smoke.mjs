import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { chromium, devices } from "playwright";
import pg from "pg";

const { LOCAL_DATABASE_URL: connectionString, APP_URL = "http://localhost:3000" } = process.env;
if (!connectionString) throw new Error("Set LOCAL_DATABASE_URL to the disposable test database.");

const db = new pg.Pool({ connectionString });
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const room = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
const errors = [];
let matchId;

async function open(contextOptions = {}) {
  const context = await browser.newContext(contextOptions);
  context.setDefaultTimeout(15_000);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
}

async function charge(page, ms) {
  await page.bringToFront();
  const button = page.getByRole("button", { name: "Hold to charge, release to fire" });
  await button.focus();
  await page.keyboard.down("Space");
  await page.waitForTimeout(ms);
  await page.keyboard.up("Space");
}

try {
  const host = await open({ viewport: { width: 1280, height: 720 } });
  await host.goto(`${APP_URL}/host`);
  await host.getByRole("button", { name: "Get host user ID" }).click();
  const identity = host.getByLabel("Host user ID");
  await identity.waitFor();
  const { rows } = await db.query(
    "insert into game_private.matches (room_code, host_user_id) values ($1, $2) returning id",
    [room, await identity.inputValue()],
  );
  matchId = rows[0].id;
  await host.getByLabel("Match UUID").fill(matchId);
  await host.getByLabel("Room code").fill(room);
  await host.getByRole("button", { name: "Open projector" }).click();
  await host.getByRole("button", { name: "Start match" }).waitFor();

  const phones = [];
  for (const name of ["Ion", "Nova", "Flux"]) {
    const phone = await open(devices["iPhone 13"]);
    await phone.goto(`${APP_URL}/play?room=${room}`);
    await phone.getByLabel("Handle").fill(name);
    await phone.getByRole("button", { name: "Join match" }).click();
    await phone.getByRole("heading", { name, exact: true }).waitFor();
    phones.push(phone);
  }
  const [ion, nova, flux] = phones;
  await nova.reload();
  await nova.getByRole("heading", { name: "Nova", exact: true }).waitFor();
  await host.getByRole("button", { name: "Start match" }).click();
  await ion.getByRole("button", { name: "Hold to charge, release to fire" }).waitFor();

  // Arrange a short deterministic combat fixture. All actions and effects
  // after this setup still pass through the public game RPCs and RLS.
  await db.query(`
    update game_private.active_players p
    set position = extensions.st_makepoint(i.spawn_slot * 3, 0),
        hp = case when i.spawn_slot = 0 then 100 else 35 end
    from game_private.participants i
    where p.match_id = $1 and (i.match_id, i.id) = (p.match_id, p.id)
  `, [matchId]);

  await nova.getByText("35 HP", { exact: true }).waitFor();
  await nova.getByRole("button", { name: /Shield/ }).click();
  await charge(ion, 420);
  await host.getByText("RLS BLOCK", { exact: true }).first().waitFor();
  assert.equal(await nova.getByLabel("Health").getAttribute("value"), "35");

  await ion.waitForTimeout(1_500);
  await charge(ion, 1_770);
  await nova.getByRole("heading", { name: "Ghost", exact: true }).waitFor();
  await nova.getByRole("button", { name: /Ion/ }).click();
  await nova.getByText("Vote cast.").waitFor();

  await ion.waitForTimeout(1_450);
  await charge(ion, 1_770);
  await host.locator(".arena-winner").getByRole("heading", { name: "Ion" }).waitFor();
  await ion.getByRole("heading", { name: "You win" }).waitFor();
  await flux.getByRole("heading", { name: "Ion" }).waitFor();

  const { rows: winners } = await db.query(`
    select i.name from game_private.active_players p
    join game_private.participants i using (match_id, id)
    where p.match_id = $1
  `, [matchId]);
  assert.deepEqual(winners, [{ name: "Ion" }]);
  const { rows: journal } = await db.query(
    "select payload from game_private.events where match_id = $1 order by sequence",
    [matchId],
  );
  await Promise.all([host, ...phones].map((page) => page.context().close()));
  const replay = await open({ viewport: { width: 1280, height: 720 } });
  await replay.route("**/rest/v1/**", (route) => route.abort());
  await replay.goto(`${APP_URL}/replay`);
  await replay.getByLabel("Playback speed").selectOption("3");
  await replay.waitForFunction(() => {
    const input = document.querySelector('input[type="file"]');
    return input && !input.disabled;
  });
  await replay.getByLabel("Open recording").setInputFiles({
    name: "match.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      version: 1, matchId, frames: journal.map(({ payload }) => payload),
    })),
  });
  try {
    await replay.locator(".arena-winner").getByRole("heading", { name: "Ion" }).waitFor({ timeout: 25_000 });
  } catch (error) {
    throw new Error(`Replay failed: ${await replay.locator("main").innerText()}`, { cause: error });
  }
  assert.deepEqual(errors, []);
  console.log("Browser smoke passed: join, reload, private frames, shield, combat, ghost vote, winner and offline replay.");
} finally {
  await browser.close();
  await db.end();
}
