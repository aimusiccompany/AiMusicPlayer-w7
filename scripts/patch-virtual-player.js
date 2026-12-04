const fs = require('node:fs');
const path = require('node:path');

const dist = path.join(__dirname, '../node_modules/@ai-music-corp/virtual-player/dist');

function patch(relativePath, replacements) {
  const file = path.join(dist, relativePath);
  const original = fs.readFileSync(file, 'utf8');
  let source = original.replace(/\r\n/g, '\n');
  for (const [before, after] of replacements) {
    if (source.includes(after)) continue;
    if (!source.includes(before)) throw new Error('Virtual Player patch no longer matches ' + relativePath);
    source = source.replace(before, after);
  }
  if (source !== original) fs.writeFileSync(file, source);
}

// Both exact-schedule controllers must accept a record that ends at the slot boundary.
for (const [file, key] of [['ad-controller.js', 'ad'], ['special-ad-controller.js', 'specialAd']]) {
  const expression = 'currentTime + s.' + key + '.audios[audioIndex].duration';
  patch('controllers/' + file, [[expression + ' < s.endTime', expression + ' <= s.endTime']]);
}

// Keep working slots and cached tracks on partial failure. Retry only degraded fetches
// on the next existing polling tick, and validate their songs again against the server.
patch('fetchers/playlist-fetcher.js', [
  ['const cacheDate = cachedData === null || cachedData === void 0 ? void 0 : cachedData.checkedAt;',
    'const cacheDate = cachedData && !cachedData.retrySoon ? cachedData.checkedAt : undefined;\n        let retrySoon = false;'],
  ['const { data: songs, error } = await client', 'const { data: songs, error } = await Promise.resolve(client'],
  [".select('id, name, duration, url, album:albums(id, name, cover_url)');",
    ".select('id, name, duration, url, album:albums(id, name, cover_url)')).catch((error) => ({ error }));"],
  ['            if (error)\n                return;\n            const playlist = {',
    '            if (error) {\n                retrySoon = true;\n                console.warn("[playlist] Track list unavailable", s.playlist_id, error.code || error.message);\n                if (!cachedPlaylist) return;\n                return { ...cachedPlaylist, startTime: s.start_time, endTime: s.end_time };\n            }\n            const playlist = {'],
  ['        return {\n            data: schedules', '        return {\n            retrySoon,\n            data: schedules'],
  ['.filter((p) => p !== undefined)\n                .sort', '.filter((p) => p !== undefined)\n                .map((p) => ({ ...p, scheduleSignature: JSON.stringify(p.songs.map((song) => [song.id, song.name, song.audio.url, song.audio.duration])) }))\n                .sort']
]);

const sameSchedule = (left, right) => left + '?.id !== ' + right + '?.id || ' +
  left + '?.startTime !== ' + right + '?.startTime || ' +
  left + '?.endTime !== ' + right + '?.endTime || ' +
  left + '?.scheduleSignature !== ' + right + '?.scheduleSignature';
patch('controllers/playlist-controller.js', [
  ['currentPlaylist.id !== (activePlaylist === null || activePlaylist === void 0 ? void 0 : activePlaylist.id)', sameSchedule('currentPlaylist', 'activePlaylist')],
  ['(activePlaylist === null || activePlaylist === void 0 ? void 0 : activePlaylist.id) !== (currentPlaylist === null || currentPlaylist === void 0 ? void 0 : currentPlaylist.id)', sameSchedule('activePlaylist', 'currentPlaylist')]
]);

patch('fetchers/fetcher.js', [
  ['instance.updateInterval_m * MINUTE)', '(cachedData.retrySoon ? MINUTE : instance.updateInterval_m * MINUTE))'],
  ['const { error, data } = await this.fetchFromRemote', 'const { error, data, retrySoon } = await this.fetchFromRemote'],
  ['checkedAt: currentTime,\n                    data', 'checkedAt: currentTime,\n                    retrySoon,\n                    data']
]);

// Validate persisted programme and ad data before computing the first record.
// Fetchers still publish their cached values when the network is unavailable.
patch('virtual-player.js', [
  ['await Promise.all(allFetchers.map((fetcher) => fetcher.fetch()));',
    'await Promise.all(allFetchers.map((fetcher) => fetcher.fetch(true)));']
]);
