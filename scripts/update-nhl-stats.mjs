import fs from "node:fs";
import path from "node:path";

const SEASON_ID = "20262027";
const OUTPUT_PATH = path.resolve("data", `nhl-stats-${SEASON_ID}.json`);
const PAGE_SIZE = 100;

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

async function fetchJson(url) {
    const res = await fetch(url, {
        headers: {
            "Accept": "application/json",
            "User-Agent": "PoolHobbyStatsBot/1.0"
        }
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status} sur ${url}`);
    }
    return res.json();
}

async function fetchAllPaginatedRows(basePath, sortJson) {
    const allRows = [];
    let start = 0;
    let total = Infinity;

    while (start < total) {
        const encodedSort = encodeURIComponent(sortJson);
        const cayenne = encodeURIComponent(`seasonId=${SEASON_ID} and gameTypeId=2`);
        const url = `https://api.nhle.com/stats/rest/en/${basePath}?isAggregate=false&isGame=false&sort=${encodedSort}&start=${start}&limit=${PAGE_SIZE}&cayenneExp=${cayenne}`;

        const payload = await fetchJson(url);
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

async function main() {
    const [skaterRows, goalieRows] = await Promise.all([
        fetchAllPaginatedRows(
            "skater/summary",
            JSON.stringify([
                { property: "points", direction: "DESC" },
                { property: "goals", direction: "DESC" },
                { property: "playerId", direction: "ASC" }
            ])
        ),
        fetchAllPaginatedRows(
            "goalie/summary",
            JSON.stringify([
                { property: "wins", direction: "DESC" },
                { property: "gamesPlayed", direction: "DESC" },
                { property: "playerId", direction: "ASC" }
            ])
        )
    ]);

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

    const payload = {
        seasonId: SEASON_ID,
        updatedAt: new Date().toISOString(),
        skatersFetched: skaterRows.length,
        goaliesFetched: goalieRows.length,
        players
    };

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
    console.log(
        `Mis à jour ${OUTPUT_PATH} (${skaterRows.length} lignes patineurs, ${goalieRows.length} lignes gardiens, ${Object.keys(players).length} joueurs uniques)`
    );
}

main().catch((err) => {
    console.error("Erreur mise à jour stats NHL :", err);
    process.exit(1);
});
