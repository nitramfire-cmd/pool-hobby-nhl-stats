import fs from "node:fs";
import path from "node:path";

const SEASON_ID = "20262027";
const OUTPUT_PATH = path.resolve("data", `nhl-stats-${SEASON_ID}.json`);
const PAGE_SIZE = 100;
const MAX_RETRIES = 3;

const NHL_TEAMS = [
    "ANA", "BOS", "BUF", "CGY", "CAR", "CHI", "COL", "CBJ",
    "DAL", "DET", "EDM", "FLA", "LAK", "MIN", "MTL", "NSH",
    "NJD", "NYI", "NYR", "OTT", "PHI", "PIT", "SJS", "SEA",
    "STL", "TBL", "TOR", "UTA", "VAN", "VGK", "WSH", "WPG"
];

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
            throw new Error(`HTTP ${res.status} sur ${url}${bodyPreview ? ` - ${bodyPreview.slice(0, 200)}` : ""}`);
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

async function fetchAllPaginatedRows(basePath, sortArray) {
    const allRows = [];
    let start = 0;
    let total = Infinity;

    while (start < total) {
        const params = new URLSearchParams({
            isAggregate: "false",
            isGame: "false",
            start: String(start),
            limit: String(PAGE_SIZE),
            cayenneExp: `seasonId=${SEASON_ID} and gameTypeId=2`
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

        if (rows.length === 0) break;

        allRows.push(...rows);
        start += rows.length;

        if (rows.length < PAGE_SIZE) break;
    }

    return allRows;
}

async function fetchGoalieScoringMap() {
    const scoringById = new Map();
    const scoringByName = new Map();

    try {
        const rows = await fetchAllPaginatedRows("goalie/skaterStats", [
            { property: "points", direction: "DESC" },
            { property: "playerId", direction: "ASC" }
        ]);

        for (const row of rows) {
            const g = Number(row.goals ?? 0);
            const a = Number(row.assists ?? 0);
            const pts = Number(row.points ?? (g + a));
            const entry = {
                g: Number.isFinite(g) ? g : 0,
                a: Number.isFinite(a) ? a : 0,
                pts: Number.isFinite(pts) ? pts : ((Number.isFinite(g) ? g : 0) + (Number.isFinite(a) ? a : 0))
            };

            if (row.playerId != null) {
                scoringById.set(Number(row.playerId), entry);
            }
            const norm = normalizePlayerName(row.goalieFullName || row.skaterFullName || row.playerName || "");
            if (norm) {
                scoringByName.set(norm, entry);
            }
        }
    } catch (err) {
        console.warn(`⚠️ goalie/skaterStats indisponible (${err.message}). Repli sur les champs du résumé gardien.`);
    }

    return { scoringById, scoringByName };
}

function readExistingPayload(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (parsed?.seasonId !== SEASON_ID) return null;
        return parsed;
    } catch {
        return null;
    }
}

function extractLocalizedName(field) {
    if (!field) return "";
    if (typeof field === "string") return field;
    return field.default || field.fr || field.en || "";
}

async function fetchClubStats20262027() {
    const players = {};
    let skatersFetched = 0;
    let goaliesFetched = 0;

    for (const team of NHL_TEAMS) {
        const url = `https://api-web.nhle.com/v1/club-stats/${team}/${SEASON_ID}/2`;
        const data = await fetchJsonWithRetry(url);

        const skaters = Array.isArray(data?.skaters) ? data.skaters : [];
        const goalies = Array.isArray(data?.goalies) ? data.goalies : [];

        for (const s of skaters) {
            const fullName = `${extractLocalizedName(s.firstName)} ${extractLocalizedName(s.lastName)}`.trim();
            const norm = normalizePlayerName(fullName);
            if (!norm) continue;
            const g = Number(s.goals ?? 0);
            const a = Number(s.assists ?? 0);
            players[norm] = {
                role: "skater",
                gp: Number(s.gamesPlayed ?? 0),
                g,
                a,
                pts: Number(s.points ?? (g + a))
            };
            skatersFetched += 1;
        }

        for (const go of goalies) {
            const fullName = `${extractLocalizedName(go.firstName)} ${extractLocalizedName(go.lastName)}`.trim();
            const norm = normalizePlayerName(fullName);
            if (!norm) continue;
            const g = Number(go.goals ?? 0);
            const a = Number(go.assists ?? 0);
            const safeG = Number.isFinite(g) ? g : 0;
            const safeA = Number.isFinite(a) ? a : 0;
            players[norm] = {
                role: "goalie",
                gp: Number(go.gamesPlayed ?? 0),
                w: Number(go.wins ?? 0),
                l: Number(go.losses ?? 0),
                ot: Number(go.overtimeLosses ?? 0),
                so: Number(go.shutouts ?? 0),
                g: safeG,
                a: safeA,
                pts: safeG + safeA
            };
            goaliesFetched += 1;
        }
    }

    return { players, skatersFetched, goaliesFetched };
}

async function main() {
    const existing = readExistingPayload(OUTPUT_PATH);

    try {
        const [skaterRows, goalieRows, goalieScoring] = await Promise.all([
            fetchAllPaginatedRows("skater/summary", [
                { property: "points", direction: "DESC" },
                { property: "goals", direction: "DESC" },
                { property: "playerId", direction: "ASC" }
            ]),
            fetchAllPaginatedRows("goalie/summary", [
                { property: "wins", direction: "DESC" },
                { property: "gamesPlayed", direction: "DESC" },
                { property: "playerId", direction: "ASC" }
            ]),
            fetchGoalieScoringMap()
        ]);

        if (skaterRows.length === 0 && goalieRows.length === 0) {
            throw new Error("Réponse REST vide pour 20262027.");
        }

        const players = {};

        for (const row of skaterRows) {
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
            const norm = normalizePlayerName(row.goalieFullName || row.playerName || "");
            if (!norm) continue;

            const byId = row.playerId != null ? goalieScoring.scoringById.get(Number(row.playerId)) : null;
            const byName = goalieScoring.scoringByName.get(norm);
            const scoring = byId || byName;

            const g = Number(row.goals ?? scoring?.g ?? 0);
            const a = Number(row.assists ?? scoring?.a ?? 0);
            const safeG = Number.isFinite(g) ? g : 0;
            const safeA = Number.isFinite(a) ? a : 0;

            players[norm] = {
                role: "goalie",
                gp: Number(row.gamesPlayed ?? 0),
                w: Number(row.wins ?? 0),
                l: Number(row.losses ?? 0),
                ot: Number(row.otLosses ?? 0),
                so: Number(row.shutouts ?? 0),
                g: safeG,
                a: safeA,
                pts: safeG + safeA
            };
        }

        if (existing && JSON.stringify(existing.players) === JSON.stringify(players)) {
            console.log(`ℹ️ Aucun changement détecté (${SEASON_ID}, ${Object.keys(players).length} joueurs).`);
            return;
        }

        const payload = {
            seasonId: SEASON_ID,
            source: "stats-rest",
            updatedAt: new Date().toISOString(),
            skatersFetched: skaterRows.length,
            goaliesFetched: goalieRows.length,
            players
        };

        fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
        fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
        console.log(`✅ Mis à jour ${OUTPUT_PATH} via stats-rest (${Object.keys(players).length} joueurs).`);
        return;
    } catch (restErr) {
        console.warn(`⚠️ stats-rest indisponible pour ${SEASON_ID} (${restErr.message}). Bascule sur api-web club-stats 2026-27...`);
    }

    const clubData = await fetchClubStats20262027();
    const clubCount = Object.keys(clubData.players).length;

    if (clubCount === 0) {
        throw new Error(`Impossible de récupérer les stats ${SEASON_ID} (ni stats-rest ni api-web).`);
    }

    if (existing && JSON.stringify(existing.players) === JSON.stringify(clubData.players)) {
        console.log(`ℹ️ Aucun changement détecté (${SEASON_ID}, ${clubCount} joueurs).`);
        return;
    }

    const payload = {
        seasonId: SEASON_ID,
        source: "api-web-club-stats",
        updatedAt: new Date().toISOString(),
        skatersFetched: clubData.skatersFetched,
        goaliesFetched: clubData.goaliesFetched,
        players: clubData.players
    };

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
    console.log(`✅ Mis à jour ${OUTPUT_PATH} via api-web club-stats (${clubCount} joueurs).`);
}

main().catch((err) => {
    console.error("Erreur mise à jour stats NHL :", err);
    process.exit(1);
});
