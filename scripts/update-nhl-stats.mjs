import fs from "node:fs";
import path from "node:path";

const SEASON_ID = "20262027";
const OUTPUT_PATH = path.resolve("data", `nhl-stats-${SEASON_ID}.json`);

function normalizePlayerName(name) {
    return String(name || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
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

async function main() {
    const skaterUrl = `https://api.nhle.com/stats/rest/en/skater/summary?isAggregate=false&isGame=false&sort=%5B%7B%22property%22%3A%22points%22%2C%22direction%22%3A%22DESC%22%7D%5D&start=0&limit=1000&cayenneExp=seasonId%3D${SEASON_ID}%20and%20gameTypeId%3D2`;
    const goalieUrl = `https://api.nhle.com/stats/rest/en/goalie/summary?isAggregate=false&isGame=false&sort=%5B%7B%22property%22%3A%22wins%22%2C%22direction%22%3A%22DESC%22%7D%5D&start=0&limit=500&cayenneExp=seasonId%3D${SEASON_ID}%20and%20gameTypeId%3D2`;

    const [skaterData, goalieData] = await Promise.all([
        fetchJson(skaterUrl),
        fetchJson(goalieUrl)
    ]);

    const players = {};

    for (const row of (skaterData.data || [])) {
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

    for (const row of (goalieData.data || [])) {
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
        players
    };

    fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
    fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2), "utf8");
    console.log(`Mis à jour ${OUTPUT_PATH} (${Object.keys(players).length} joueurs)`);
}

main().catch((err) => {
    console.error("Erreur mise à jour stats NHL :", err);
    process.exit(1);
});
