import fs from "node:fs";
import path from "node:path";

const SEASON_ID = "20262027";
const FALLBACK_SEASON_ID = "20252026";
const OUTPUT_PATH = path.resolve("data", `nhl-stats-${SEASON_ID}.json`);
const PAGE_SIZE = 100;
const MAX_RETRIES = 3;

function normalizePlayerName(name) {
    return String(name || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, " ")
        .replace(/[^a-z0-9\s-]/g, " ")
        .replace(/-/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, attempt = 1) {
    try {
        const res = await fetch(url, {
            headers: {
                "Accept": "application/json, text/plain, */*",
                "User-Agent": "Mozilla/5.0 (compatible; PoolHobbyBot/1.0)"
            }
        });

        if (!res.ok) {
            const bodyPreview = await res.text().catch(() => "");
            const isRetryable = res.status === 429 || res.status >= 500;
            if (isRetryable && attempt < MAX_RETRIES) {
                const delay = attempt * 1500;
                console.warn(`⚠️ HTTP ${res.status} (tentative ${attempt}/${MAX_RETRIES}), nouvel essai dans ${delay} ms...`);
                await sleep(delay);
                return fetchJsonWithRetry(url, attempt + 1);
            }
            throw new Error(`HTTP ${res.status} sur ${url} ${bodyPreview ? `- ${bodyPreview.slice(0, 220)}` : ""}`);
        }

        return res.json();
    } catch (err) {
        const msg = String(err.message || "");
        const isClientError = msg.includes("HTTP 400") || msg.includes("HTTP 404");
        if (attempt < MAX_RETRIES && !isClientError) {
            const delay = attempt * 1500;
            console.warn(`⚠️ Erreur réseau (tentative ${attempt}/${MAX_RETRIES}), nouvel essai dans ${delay} ms...`);
            await sleep(delay);
            return fetchJsonWithRetry(url, attempt + 1);
        }
        throw err;
    }
}

async function fetchAllPaginatedRows(basePath, sortArray, seasonId) {
    const allRows = [];
    let start = 0;
    let total = Infinity;

    while (start < total) {
        const params = new URLSearchParams({
            isAggregate: "false",
            isGame: "false",
            start: String(start),
            limit: String(PAGE_SIZE),
            cayenneExp: `seasonId=${seasonId} and gameTypeId=2`
        });

        if (Array.isArray(sortArray) && sortArray.length > 0) {
            params.set("sort", JSON.stringify(sortArray));
        }

        const url = `https://api.nhle.com/stats/rest/en/${basePath}?${params.toString()}`;
        const payload = await fetchJsonWithRetry(url);
        const rows = Array.isArray(payload.data) ? payload.data : [];

        if (typeof payload.total === "number") {
            total = payload.total;
        }

        if (rows.length === 0) {
            break;
        }

        allRows.push(...rows);
        start += rows.length;

        if (rows.length < PAGE_SIZE) {
            break;
        }
    }

    return allRows;
}

function readExistingPayload(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return null;
    }
}

async function fetchSkatersWithFallback(existingPayload) {
    const sortSkaters = [
        { property: "points", direction: "DESC" },
        { property: "goals", direction: "DESC" },
        { property: "playerId", direction: "ASC" }
    ];

    try {
        return await fetchAllPaginatedRows("skater/summary", sortSkaters, SEASON_ID);
    } catch (err) {
        console.warn(`⚠️ Skaters ${SEASON_ID} refusé (${err.message}). Tentative fallback ${FALLBACK_SEASON_ID}...`);
        try {
            return await fetchAllPaginatedRows("skater/summary", sortSkaters, FALLBACK_SEASON_ID);
        } catch (fallbackErr) {
            console.warn(`⚠️ Fallback patineurs échoué (${fallbackErr.message}). Conservation des patineurs existants.`);
            const existingPlayers = existingPayload?.players || {};
            return Object.entries(existingPlayers)
                .filter(([, p]) => p && p.role === "skater")
                .map(([norm, p]) => ({
                    __fromCache: true,
                    norm,
                    data: p
                }));
        }
    }
}

async function fetchGoaliesWithFallback(existingPayload) {
    try {
        return await fetchAllPaginatedRows(
            "goalie/summary",
            [{ property: "wins", direction: "DESC" }],
            SEASON_ID
        );
    } catch (err) {
        console.warn(`⚠️ Goalies ${SEASON_ID} refusé (${err.message}). Tentative fallback ${FALLBACK_SEASON_ID}...`);
        try {
            return await fetchAllPaginatedRows(
                "goalie/summary",
                [{ property: "wins", direction: "DESC" }],
                FALLBACK_SEASON_ID
            );
        } catch (fallbackErr) {
            console.warn(`⚠️ Fallback gardiens échoué (${fallbackErr.message}). Conservation des gardiens existants.`);
            const existingPlayers = existingPayload?.players || {};
            return Object.entries(existingPlayers)
                .filter(([, p]) => p && p.role === "goalie")
                .map(([norm, p]) => ({
                    __fromCache: true,
                    norm,
                    data: p
                }));
        }
    }
}

async function main() {
    const existing = readExistingPayload(OUTPUT_PATH);

    const [skaterRows, goalieRows] = await Promise.all([
        fetchSkatersWithFallback(existing),
        fetchGoaliesWithFallback(existing)
    ]);

    if (skaterRows.length === 0 && goalieRows.length === 0) {
        throw new Error("Réponse vide (0 patineurs, 0 gardiens) — écriture annulée.");
    }

    const players = {};

    for (const row of skaterRows) {
        if (row.__fromCache && row.norm && row.data) {
            players[row.norm] = row.data;
            continue;
        }
        const norm = normalizePlayerName(row.skaterFullName || row.playerName || "");
        if (!norm) continue;
        const g = Number(row.goals ?? 0);
        const a = Number(row.assists ?? 0);
        players[norm] = {
            role: "skater",
            gp: Number(row.gamesPlayed ?? 0),
            g,
            a,
            pts: Number(row.points ?? (g + a))
        };
    }

    for (const row of goalieRows) {
        if (row.__fromCache && row.norm && row.data) {
            players[row.norm] = row.data;
            continue;
        }
        const norm = normalizePlayerName(row.goalieFullName || row.playerName || "");
        if (!norm) continue;
        const g = Number(row.goals ?? 0);
        const a = Number(row.assists ?? 0);
        players[norm] = {
            role: "goalie",
            gp: Number(row.gamesPlayed ?? 0),
            w: Number(row.wins ?? 0),
            l: Number(row.losses ?? 0),
            ot: Number(row.otLosses ?? 0),
            so: Number(row.shutouts ?? 0),
            pts: g + a
        };
    }

    const samePlayers = existing && JSON.stringify(existing.players) === JSON.stringify(players);
    if (samePlayers) {
        console.log(`ℹ️ Aucun changement détecté dans ${OUTPUT_PATH} (${Object.keys(players).length} joueurs).`);
        return;
    }

    const cachedSkaterCount = skaterRows.filter((r) => r.__fromCache).length;
    const cachedGoalieCount = goalieRows.filter((r) => r.__fromCache).length;
    const payload = {
        seasonId: SEASON_ID,
        updatedAt: new Date().toISOString(),
        skatersFetched: cachedSkaterCount > 0 ? 0 : skaterRows.length,
        goaliesFetched: cachedGoalieCount > 0 ? 0 : goalieRows.length,
        players
    };

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
    console.log(
        `✅ Mis à jour ${OUTPUT_PATH} (${skaterRows.length} patineurs${cachedSkaterCount ? " en cache" : ""}, ${goalieRows.length} gardiens${cachedGoalieCount ? " en cache" : ""}, ${Object.keys(players).length} joueurs uniques)`
    );
}

main().catch((err) => {
    console.error("Erreur mise à jour stats NHL :", err);
    process.exit(1);
});
