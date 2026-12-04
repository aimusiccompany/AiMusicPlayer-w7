/**
 * Virtual Player – Kurulum (Setup 1.0.37) ile aynı kullanım:
 * IndexedDB persist, VirtualPlayerState (mode: cached), upcomingSchedule.
 */
import { createClient } from '@supabase/supabase-js'
import {
  VirtualPlayer,
  VirtualPlayerState,
  FileCacheManager,
  createIndexedDBStorage,
  createJSONStorage,
  getLocalStartOfDay
} from '@ai-music-corp/virtual-player'
import pkg from '../package.json'

const DAY = 86400000 // 24 * 60 * 60 * 1000

const SUPABASE_URL = 'https://api.aimusic.com.tr'
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp1aXN1aHVlcHZxc2Nzd2NvY3FpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3MTgwNDUzODUsImV4cCI6MjAzMzYyMTM4NX0.Lo0dFFPUNvsLIBxitmsi_mmTtDlVABsqgd74rGrvHq0'

/**
 * Çalınacak kayıt seçimi (yeni oynatıcı ile aynı ilke): kütüphanenin gerçek zamanlı
 * simülasyonunun CANLI kaydı (system.activeRecord) asıl kaynaktır; liste için hesaplanan
 * günlük zaman çizelgesi yalnızca görünüm ve yedektir.
 *
 * Eskiden yalnızca zaman çizelgesindeki slot çalınıyordu. Çizelge bir tahmindir ve en fazla
 * 5 dk'da bir yenilenir; program değişince (panelden playlist güncellemesi, reklam ekleme)
 * kütüphanenin gerçekten çaldığı kayıtla çizelgedeki slot ayrışıyor, yenilemede parça
 * ortasında geçiş isteniyor ve geçiş sırası geldiğinde slot çoktan bitmiş oluyordu →
 * sıradaki slota kadar sessizlik.
 *
 * Canlı kayıt cihaz saatini kapsamıyorsa (kütüphane döngüsü takıldı / henüz hazır değil)
 * çizelgedeki slota düşülür; ikisi de yoksa kayıt yok.
 */
function snapshotToPlayerState(system, playback, playlist, ad, specialAd, stockAd, upcomingSchedule = [], deviceTimeMs = null) {
  const sys = system || {}
  const devMs = deviceTimeMs != null ? deviceTimeMs : getDeviceTimeMs()
  const live = sys.activeRecord && sys.activeRecord.audio && sys.activeRecord.audio.url ? sys.activeRecord : null
  const liveStart = live ? (live.startTime != null ? live.startTime : 0) : 0
  const liveEnd = live ? liveStart + (live.audio.duration || 0) : 0
  const liveCurrent = !!live && devMs >= liveStart - 1000 && devMs < liveEnd + 2000
  let rec = liveCurrent ? live : null
  let deviceTimeRecordIndex = -1
  if (upcomingSchedule && upcomingSchedule.length > 0) {
    for (let i = 0; i < upcomingSchedule.length; i++) {
      const r = upcomingSchedule[i]
      const startMs = r.startTime != null ? r.startTime : 0
      const endMs = r.endTime != null ? r.endTime : (startMs + (r.audio && r.audio.duration ? r.audio.duration : 0))
      if (rec) {
        // Canlı kaydın listedeki yeri: çizelgenin geçmiş kısmı gerçek geçmiştir, başlangıç saati birebir eşleşir
        if (startMs === liveStart && r.type === rec.type) {
          deviceTimeRecordIndex = i
          break
        }
      } else if (devMs >= startMs && devMs < endMs) {
        rec = r
        deviceTimeRecordIndex = i
        break
      }
    }
  }
  // Yayın bitmiş say: sadece gerçekten son kayıt bittiyse (24:00 placeholder hariç)
  let broadcastEnded = false
  if (rec === null && upcomingSchedule && upcomingSchedule.length > 0) {
    const realRecords = upcomingSchedule.filter((r) => {
      const end = r.endTime != null ? r.endTime : (r.startTime != null ? r.startTime + (r.audio && r.audio.duration ? r.audio.duration : 0) : 0)
      return end < DAY
    })
    if (realRecords.length > 0) {
      const lastEnd = realRecords[realRecords.length - 1]
      const lastEndMs = lastEnd.endTime != null ? lastEnd.endTime : (lastEnd.startTime != null ? lastEnd.startTime + (lastEnd.audio && lastEnd.audio.duration ? lastEnd.audio.duration : 0) : 0)
      broadcastEnded = devMs >= lastEndMs
    }
  }
  const songQueue = (playback || {}).songQueue || []
  const playlists = (playlist || {}).playlists || []
  const userPlaylists = (playlist || {}).userPlaylists || []
  const adSchedules = (ad || {}).schedules || []
  const specialAdSchedules = (specialAd || {}).schedules || []
  const stockAdSchedules = (stockAd || {}).schedules || []
  const activePlaylist = sys.activePlaylist
  const songs = activePlaylist && activePlaylist.songs ? activePlaylist.songs : []
  const duration = rec && rec.audio ? rec.audio.duration / 1000 : 0
  const playOffset = rec ? Math.max(0, (devMs - (rec.startTime != null ? rec.startTime : 0)) / 1000) : 0

  // Referans: ana liste VP'nin ürettiği upcomingSchedule (history) ile aynı; her kayıt gerçek startTime/endTime ve coverUrl taşır
  // Yayın bitmişse geçmiş listeyi gösterme; 24:00:00 placeholder kayıtlarını listeden çıkar
  const recordsToMap = broadcastEnded ? [] : upcomingSchedule.filter((record) => (record.startTime ?? 0) < DAY)
  // VP o günün tüm akışını ve anlık parçayı veriyor; doğrudan recordsToMap kullanıyoruz, ek merge yok
  const mergedPlaylist = recordsToMap.map((record) => {
    const startMs = record.startTime != null ? record.startTime : 0
    const endMs = record.endTime != null ? record.endTime : (startMs + (record.audio && record.audio.duration ? record.audio.duration : 0))
    const durationSec = (record.audio && record.audio.duration) ? record.audio.duration / 1000 : 0
    let tag = 'MÜZİK'
    let tagSlug = 'muzik'
    let artworkUrl = null
    let artist = '—'
    if (record.type === 'song') {
      tag = 'MÜZİK'
      tagSlug = 'muzik'
      artworkUrl = (record.album && record.album.coverUrl) || null
      artist = (record.album && record.album.name) || (record.audio && record.audio.name) || '—'
    } else if (record.type === 'ad') {
      tag = 'Reklam'
      tagSlug = 'reklam'
      artist = 'Reklam'
    } else if (record.type === 'specialAd') {
      tag = 'Özel Gün'
      tagSlug = 'ozel-gun'
      artworkUrl = record.coverUrl || null
      artist = 'Özel Gün'
    } else if (record.type === 'stockAd') {
      tag = 'Stok Sihirbazı'
      tagSlug = 'stok-sihirbazi'
      artworkUrl = record.coverUrl || null
      artist = 'Stok Sihirbazı'
    }
    return {
      id: record.type === 'song' ? record.id : 'rec-' + record.type + '-' + record.id + '-' + startMs,
      startTimeMs: startMs,
      endTimeMs: endMs,
      title: record.name || '—',
      artist,
      genre: artist,
      duration: durationSec,
      time: formatTimeOfDayMs(startMs),
      timeEnd: formatTimeOfDayMs(endMs),
      tag,
      tagSlug,
      recordType: record.type,
      artworkUrl,
      audio: record.audio || null
    }
  })

  let mergedCurrentIndex = deviceTimeRecordIndex >= 0 ? deviceTimeRecordIndex : -1
  if (mergedCurrentIndex < 0 && rec) {
    for (let i = 0; i < mergedPlaylist.length; i++) {
      const item = mergedPlaylist[i]
      const matchBySong = rec.type === 'song' && item.recordType === 'song' && String(item.id) === String(rec.id)
      const matchBySlot = rec.type !== 'song' && item.recordType === rec.type && item.startTimeMs === (rec.startTime != null ? rec.startTime : 0)
      if (matchBySong || matchBySlot) {
        mergedCurrentIndex = i
        break
      }
    }
  }
  if (mergedCurrentIndex < 0 && mergedPlaylist.length > 0 && devMs >= mergedPlaylist[mergedPlaylist.length - 1].endTimeMs) {
    mergedCurrentIndex = mergedPlaylist.length - 1
  }
  if (mergedCurrentIndex < 0 && mergedPlaylist.length > 0) mergedCurrentIndex = 0

  // Sağ panel Reklamlarım: eski kompakt format (başlık, süre, zaman aralığı, etiket)
  const adsForRightPanel = mergedPlaylist
    .filter((item) => item.recordType !== 'song')
    .map((item, i) => ({
      num: i + 1,
      title: item.title || '—',
      duration: item.duration,
      time: item.time || '—',
      timeEnd: item.timeEnd || '—',
      tag: item.tag || 'Anons',
      tagSlug: (item.tagSlug || 'reklam').replace(/\s+/g, '-')
    }))

  return {
    playlist: mergedPlaylist,
    ads: adsForRightPanel,
    upcomingSchedule,
    currentTrackIndex: mergedCurrentIndex,
    isPlaying: (playback || {}).songPlayState === 'playing',
    currentTime: rec ? Math.max(0, playOffset) : 0,
    duration,
    volume: (sys.volume != null ? sys.volume : 1) * 100,
    location: typeof window !== 'undefined' && window.playerState ? window.playerState.location : null,
    status: 'online',
    activeRecord: rec || null
  }
}

/** API bazen saniye (0–86400) döndürüyor; gün içi ms’e çevir (tek kaynak) */
function toDayMs(v) {
  if (v == null || isNaN(v)) return 0
  if (v > 0 && v <= 86400) return v * 1000
  return v
}

/** Gün içi ms (0..DAY) → "HH:mm:ss". Gün sonu (DAY = 24h) "24:00:00" olarak gösterilir. */
function formatTimeOfDayMs(ms) {
  if (ms == null || ms < 0) return '—'
  if (ms >= DAY) return '24:00:00'
  const h = Math.floor(ms / 3600000) % 24
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  return (
    String(h).padStart(2, '0') +
    ':' +
    String(m).padStart(2, '0') +
    ':' +
    String(s).padStart(2, '0')
  )
}

function getUpcomingSchedule(player) {
  try {
    const state = player.state.clone()
    // history TEMIZLENMIYOR (onceden `s.history = []` yaziliyordu).
    //
    // Ana oynatici startRealtimeSimulation() icinde gunun basindan su ana kadar
    // simule ediliyor, dolayisiyla history o an calan kayit dahil bugunun
    // tamamini tasiyor. Temizlendiginde simulasyon "su an"dan basliyordu ve
    // history'ye yalnizca su andan SONRA baslayan kayitlar giriyordu; o an calan
    // parca listeye hic girmiyordu. snapshotToPlayerState da
    // `devMs >= startMs && devMs < endMs` eslesmesini bulamadigi icin
    // uygulama yeniden baslatildiginda mevcut sarki calmiyor, bir sonraki
    // parcanin saati bekleniyordu.
    //
    // Klonlama mukerrer kayit uretmez: RaceAssignmentState.subscribe abone
    // olurken prevValue'yu mevcut degerle baslatir ve anlik cagri yalnizca
    // initialCall ile yapilir (kontrolcüler kullanmiyor); notifyInSync sadece
    // valtio'nun senkron bildirim bayragi.
    const tempPlayer = new VirtualPlayer({ state })
    tempPlayer.fastForwardTo(DAY)
    return tempPlayer.state.controllers.playback.state.snapshot().history || []
  } catch (error) {
    console.warn('[VP] Yayın çizelgesi hesaplanamadı:', error)
    return null
  }
}

// A late programme refresh must reconstruct the song cursor and ad statistics,
// which depend on all earlier slots, not just the current clock time.
function replayDay(state, carry, time) {
  const { system, controllers } = state.toJSON()
  const { playlist, ad, specialAd, stockAd, prayerTime, playback } = controllers
  const replay = new VirtualPlayerState({
    system: {
      ...system, currentTime: 0, deltaTime: 0, activePlaylist: undefined,
      activeRecord: carry || undefined, activeOverrides: {}
    },
    controllers: {
      playlist, prayerTime,
      ad: { schedules: ad.schedules, maxInterventionsBetweenSongs: ad.maxInterventionsBetweenSongs },
      specialAd: { schedules: specialAd.schedules, maxInterventionsBetweenSongs: specialAd.maxInterventionsBetweenSongs },
      stockAd: { schedules: stockAd.schedules, maxInterventionsBetweenSongs: stockAd.maxInterventionsBetweenSongs },
      playback: { songPlayState: playback.songPlayState, desiredVolume: playback.desiredVolume }
    }
  })
  const player = new VirtualPlayer({
    state: replay, startOfDay: system.startOfDay, maxDeltaTime: system.maxDeltaTime,
    deterministic: system.deterministic
  })
  if (time > 0) player.fastForwardTo(time)
  return player
}

function programmeSignature(state) {
  const { playlist, ad, specialAd, stockAd, prayerTime } = state.controllers
  const { playlists, specialPlaylists, userPlaylists } = playlist.state.snapshot()
  return JSON.stringify([
    playlists, specialPlaylists, userPlaylists,
    ad.state.snapshot().schedules, specialAd.state.snapshot().schedules,
    stockAd.state.snapshot().schedules, prayerTime.state.snapshot().times,
    state.system.snapshot().userInfo
  ])
}

function reconcileDay(state, carry) {
  const time = state.system.snapshot().currentTime
  if (!(time > 0 && time < DAY)) return false
  const replay = replayDay(state, carry, time).state
  const { activePlaylist, activeRecord, activeOverrides, volume } = replay.system.snapshot()
  // System subscribers may reset the song cursor and close the previous history
  // record. Restore the reconstructed controller values after those subscribers.
  state.system.unsafeDirectModify((live) => {
    Object.assign(live, structuredClone({ activePlaylist, activeRecord, activeOverrides, volume }))
  })
  for (const name of ['ad', 'specialAd', 'stockAd', 'playback']) {
    const data = structuredClone(replay.controllers[name].state.snapshot())
    state.controllers[name].state.unsafeDirectModify((live) => Object.assign(live, data))
  }
  return true
}

// Each player owns its forecast. Cancelled callbacks cannot update the next day's player.
function createScheduleCache(compute, onUpdate) {
  let value = []
  let revision = 0
  let computedRevision = -1
  let valid = false
  let scheduled = false
  let disposed = false

  return {
    invalidate() { revision++ },
    dispose() { disposed = true },
    read() {
      if (!scheduled && !disposed && computedRevision !== revision) {
        scheduled = true
        const refresh = () => {
          scheduled = false
          if (disposed) return
          const targetRevision = revision
          const fresh = compute()
          computedRevision = targetRevision
          valid = fresh !== null
          if (fresh !== null) value = fresh
          onUpdate()
        }
        if (typeof requestIdleCallback === 'function') requestIdleCallback(refresh, { timeout: 1500 })
        else setTimeout(refresh, 50)
      }
      return { value, revision: computedRevision, current: valid && computedRevision === revision }
    }
  }
}

function getDeviceTimeMs() {
  if (typeof Date === 'undefined') return 0
  const now = new Date()
  return now.getHours() * 3600000 + now.getMinutes() * 60000 + now.getSeconds() * 1000 + now.getMilliseconds()
}

/** Çalmakta olan parçadan geriye kalan süre (ms). Yoksa 0. */
function playingRemainingMs() {
  try {
    if (typeof document === 'undefined') return 0
    const a = document.getElementById('app-audio')
    if (!a || !a.src || a.paused || a.ended || a.error || a.readyState < 2) return 0
    const dur = (typeof window !== 'undefined' && window._trackDurationSec != null)
      ? window._trackDurationSec
      : (a.duration && !isNaN(a.duration) ? a.duration : 0)
    if (!dur) return 0
    const rem = (dur - a.currentTime) * 1000
    return rem > 0 ? rem : 0
  } catch (_) {
    return 0
  }
}

// ——— Ağ durumu ———
// renderer.js'teki fetch sarmalayıcısı API isteği başarısız olunca 'api-fetch-failed' yayar.
// Gün devrinde yeni günün listesi boş gelirse "ağ mı yok, akış mı yok" ayrımı buna göre yapılır.
const FAILURE_WINDOW_MS = 5 * 60 * 1000
const apiFailures = []
if (typeof window !== 'undefined') {
  window.addEventListener('api-fetch-failed', () => {
    const now = Date.now()
    apiFailures.push(now)
    while (apiFailures.length && now - apiFailures[0] > FAILURE_WINDOW_MS) apiFailures.shift()
  })
}
function networkLooksDown() {
  const now = Date.now()
  while (apiFailures.length && now - apiFailures[0] > FAILURE_WINDOW_MS) apiFailures.shift()
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || apiFailures.length > 0
}

/** Kullanıcının kaydettiği ses seviyesi (0–1); renderer.js 'aimusic_volume' anahtarına yazar. */
function readSavedVolume() {
  try {
    const raw = window.localStorage.getItem('aimusic_volume')
    if (raw == null) return null
    const v = Number(raw)
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null
  } catch (_) {
    return null
  }
}

/** Gün devrinde yeni güne taşınacak listeler (ağ yoksa yedek olarak kullanılır). */
function snapshotListsForCarry(player) {
  try {
    const pl = player.state.controllers.playlist ? player.state.controllers.playlist.state.snapshot() : null
    if (!pl || (!(pl.playlists && pl.playlists.length) && !(pl.specialPlaylists && pl.specialPlaylists.length))) return null
    const sched = (c) => (c && c.state ? (c.state.snapshot().schedules || []) : [])
    return {
      playlist: {
        playlists: pl.playlists || [],
        specialPlaylists: pl.specialPlaylists || [],
        userPlaylists: pl.userPlaylists || []
      },
      ad: sched(player.state.controllers.ad),
      specialAd: sched(player.state.controllers.specialAd),
      stockAd: sched(player.state.controllers.stockAd)
    }
  } catch (_) {
    return null
  }
}

// ——— Gün devri ———
// VirtualPlayer gün sonunda kendini KALICI olarak durdurur: startRealtimeSimulation
// içindeki scheduleNextAdvance, currentTime >= DAY olunca stopRealtimeSimulation()
// çağırıp çıkar ve bir daha planlama yapmaz. Yerel gün değiştiğinde de DAY'e
// ilerletip yeniden planlamadan çıkar. Ayrıca #advance, currentTime === DAY iken
// hemen döner — yani oynatıcı gün sonunda donar.
//
// Referans VirtualPlayerProvider bunu `currentTime === DAY` aboneliğiyle yakalayıp
// startOfDay'i bir gün ilerletiyor ve YENİ bir VirtualPlayer kuruyor. Bu port o
// bloğu atlamıştı: 24 saat açık kalan cihazlarda yayın gün bitince duruyor ve
// ertesi sabah (örn. 08:00) hiç başlamıyordu.
let _activeStartOfDay = null

function createRolloverRecord(record, playing) {
  if (!playing || record?.type !== 'song' || !record.audio?.url) return null
  const remaining = record.startTime + record.audio.duration - DAY
  if (!(remaining > 0)) return null
  const plain = JSON.parse(JSON.stringify(record))
  delete plain.endTime
  return { ...plain, startTime: 0, rolloverFrom: record.startTime,
    audio: { ...plain.audio, duration: remaining } }
}

function buildPlayerForDay(userId, client, persistStorage, startOfDay, carry, onDayEnd) {
  const unsubs = []
  const timers = []
  let replayedCarry = null
  let started = false
  let disposed = false
  let syncingReplay = false
  let appliedProgram = null
  const forecast = createScheduleCache(() => {
    try {
      const latestProgram = programmeSignature(player.state)
      if (started && appliedProgram !== latestProgram) {
        syncingReplay = true
        reconcileDay(player.state, replayedCarry)
        appliedProgram = latestProgram
      }
    } catch (error) {
      console.warn('[VP] Günün yayın sırası eşitlenemedi:', error)
      return null
    } finally {
      syncingReplay = false
    }
    return getUpcomingSchedule(player)
  }, syncState)
  let refreshPromise = null
  let pendingCarry = carry?.record

  // DİKKAT: kütüphanede `userVolume` / `userMuted` diye bir alan YOK (grep ile
  // doğrulandı). Ses tek yerden yönetiliyor: playback.desiredVolume ve ondan
  // türeyen system.volume. Gün devrinde taze state kurulunca ikisi de
  // varsayılan 1'e dönüyor ve gece 00:00'da ses %100'e fırlıyordu.
  // Gün devrinde önceki günün seviyesi, açılışta kullanıcının kaydettiği seviye taşınır.
  const carriedVolume = carry && carry.volume != null ? carry.volume : readSavedVolume()
  const state = new VirtualPlayerState({
    system: {
      mode: 'cached',
      volume: carriedVolume != null ? carriedVolume : 1,
      // Sürüm bilgisi presence_heartbeat ile panele gider (Online/Offline sayfası).
      // Eskiden boştu; Win7 cihazlar panelde "N/A" görünüyordu. 1.1.x = Win7 derlemesi.
      versionInfo: { version: pkg.version, platform: 'win7' }
    }
  })

  const player = new VirtualPlayer({ userId, startOfDay, state, maxDeltaTime: 10000 })
  // desiredVolume de taşınmalı: playback.update() her turda
  // system.volume !== desiredVolume ise system.volume'u desiredVolume'a çeker.
  // Yalnızca system.volume yazsaydık ilk tick'te tekrar 1'e dönerdi.
  if (carriedVolume != null) {
    try { player.state.controllers.playback.setDesiredVolume(carriedVolume) } catch (_) {}
  }
  // maxDeltaTime: yerel simülasyon adımı (ağ isteği değil). Ağ: Fetcher 1 dk, presence heartbeat 3 dk.
  // Referans (VirtualPlayerProvider): güne 0'dan başla, sonra startRealtimeSimulation tek sefer getLocalTime() % DAY'e sarar
  player.state.system.unsafeDirectModify({ deltaTime: 0, currentTime: 0 })
  player.use(client, persistStorage)

  // Gün devrinde ağ yoksa önceki günün akışıyla devam (yeni oynatıcı schedule-fallback ile aynı).
  // Kütüphane her gün için akışı yeniden çeker ve önbelleği güne göre anahtarlar; 00:00'da ağ
  // yoksa (mağaza ağı kapalı, vekil sunucu, kesinti) yeni günün listesi boş kalır ve cihaz ağ
  // gelene kadar susar. Yükleme bitince (status 'idle') liste boşsa ve ağ hatası görülmüşse
  // önceki günün listeleri geçici olarak konur; ağ gelince kütüphanenin kendi güncellemesi
  // (dakikalık yeniden deneme) gerçek listelerle ezer. Kütüphanenin veri akışına dokunulmaz;
  // yalnızca boş kalan duruma aynı state API'siyle yedek konur.
  if (carry && carry.lists) {
    let applied = false
    unsubs.push(player.state.system.subscribe(
      (s) => s.status,
      (status) => {
        if (applied || status !== 'idle') return
        applied = true
        try {
          const pl = player.state.controllers.playlist ? player.state.controllers.playlist.state.snapshot() : null
          const empty = !pl || (!(pl.playlists && pl.playlists.length) && !(pl.specialPlaylists && pl.specialPlaylists.length))
          if (!empty || !networkLooksDown()) return
          console.warn('[VP] yeni günün akışı alınamadı (ağ hatası); önceki günün ' + carry.lists.playlist.playlists.length + ' listesiyle devam')
          player.state.controllers.playlist.state.unsafeDirectModify(carry.lists.playlist)
          if (player.state.controllers.ad && carry.lists.ad) player.state.controllers.ad.state.unsafeDirectModify({ schedules: carry.lists.ad })
          if (player.state.controllers.specialAd && carry.lists.specialAd) player.state.controllers.specialAd.state.unsafeDirectModify({ schedules: carry.lists.specialAd })
          if (player.state.controllers.stockAd && carry.lists.stockAd) player.state.controllers.stockAd.state.unsafeDirectModify({ schedules: carry.lists.stockAd })
          forecast.invalidate()
          syncState()
        } catch (e) {
          console.warn('[VP] yedek akış uygulanamadı:', e)
        }
      },
      { notifyInSync: true }
    ))
  }

  if (pendingCarry) {
    unsubs.push(player.state.system.subscribe((s) => s.status, (status, sys) => {
      if (status !== 'idle' || !pendingCarry) return
      const record = pendingCarry
      pendingCarry = null
      const audio = document.getElementById('app-audio')
      if (!sys.activeRecord && playingRemainingMs() > 0 &&
          audio && audio.src && window.playerState?.activeRecord?.audio?.url === record.audio.url) {
        replayedCarry = record
        player.state.system.unsafeDirectModify({ activeRecord: record })
      }
    }, { notifyInSync: true }))
  }
  if (typeof window !== 'undefined') {
    window.virtualPlayer = player
    window.state = player.state
    window.requestVPSync = syncState
    window.requestVPRefresh = function () {
      if (refreshPromise) return refreshPromise
      const fetchers = Object.values(player.state.controllers).flatMap((controller) => controller?.fetchers || [])
      refreshPromise = Promise.allSettled(fetchers.map((fetcher) => fetcher.fetch(true)))
        .finally(() => {
          refreshPromise = null
          if (window.virtualPlayer !== player) return
          forecast.invalidate()
          syncState()
        })
      return refreshPromise
    }
  }

  // VP akışı: sadece parça değişince activerecord gönder. Her state tick'te göndermek play() kesintisine yol açar.
  let lastActiveRecordKey = null

  function syncState() {
    if (disposed || syncingReplay || !started) return
    const sys = player.state.system.snapshot()
    const playback = player.state.controllers.playback.state.snapshot()
    const playlist = player.state.controllers.playlist ? player.state.controllers.playlist.state.snapshot() : null
    const ad = player.state.controllers.ad ? player.state.controllers.ad.state.snapshot() : null
    const specialAd = player.state.controllers.specialAd ? player.state.controllers.specialAd.state.snapshot() : null
    const stockAd = player.state.controllers.stockAd ? player.state.controllers.stockAd.state.snapshot() : null
    const schedule = forecast.read()
    const upcomingSchedule = schedule.current ? schedule.value : []
    const deviceTimeMs = getDeviceTimeMs()

    let next = snapshotToPlayerState(sys, playback, playlist, ad, specialAd, stockAd, upcomingSchedule, deviceTimeMs)
    next.scheduleVersion = startOfDay + '|' + schedule.revision
    next.scheduleReady = schedule.current && sys.status === 'idle'
    // Geçişlerde ekran titremesin: yeni veri "kayıt yok" diyor ama parça hâlâ çalıyorsa
    // (kayıtlar arası an, gün devrinde biten parça) gösterilen kaydı/listeyi koru; kütüphane
    // hâlâ yükleniyorken (status 'loading') liste boş gelirse eski listeyi göster.
    // Eskiden koşulsuz korunuyordu: yayın bitince son parça "çalıyor" görünmeye devam ediyor,
    // kapalı günde gece yarısı dünün son şarkısı bir kez daha çalıyordu.
    if (typeof window !== 'undefined' && window.playerState) {
      const hadRecord = window.playerState.activeRecord && window.playerState.activeRecord.audio && window.playerState.activeRecord.audio.url
      const hadList = window.playerState.playlist && window.playerState.playlist.length > 0
      const newSaysOff = !next.activeRecord || !next.activeRecord.audio || !next.activeRecord.audio.url
      const newListEmpty = !next.playlist || next.playlist.length === 0
      const stillPlaying = playingRemainingMs() > 1000
      const loading = sys.status === 'loading'
      const patch = {}
      if (newSaysOff && hadRecord && stillPlaying && (sys.currentTime >= DAY || pendingCarry)) patch.activeRecord = window.playerState.activeRecord
      if (newListEmpty && hadList && (loading || !schedule.current)) {
        patch.playlist = window.playerState.playlist
        patch.currentTrackIndex = window.playerState.currentTrackIndex
        patch.ads = window.playerState.ads != null ? window.playerState.ads : next.ads
      }
      if (Object.keys(patch).length) next = Object.assign({}, next, patch)
      Object.assign(window.playerState, next)
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('virtualplayer-state', { detail: next }))
    }

    const rec = next.activeRecord
    if (pendingCarry && !sys.activeRecord && playingRemainingMs() > 0) return
    const hasRecord = rec && rec.audio && rec.audio.url
    const trackKey = hasRecord ? JSON.stringify([rec.type, rec.id, rec.startTime, rec.audio.url]) : null

    if (trackKey !== lastActiveRecordKey && typeof window !== 'undefined') {
      lastActiveRecordKey = trackKey
      if (hasRecord) {
        const curIdx = next.currentTrackIndex >= 0 ? next.currentTrackIndex : 0
        const pl = next.playlist || []
        const artworkUrl = (rec.album && rec.album.coverUrl) || (pl[curIdx] && pl[curIdx].artworkUrl) || null
        const startTimeMs = rec.startTime != null ? rec.startTime : 0
        const currentOffset = Math.max(0, (deviceTimeMs - startTimeMs) / 1000)
        // Cihaz saati ms → parça içindeki offset; renderer aynı mantıkla başlatır
        const durationMs = (rec.audio && rec.audio.duration) ? rec.audio.duration : 0
        window.dispatchEvent(new CustomEvent('virtualplayer-activerecord', {
          detail: {
            url: rec.audio.url,
            startTime: startTimeMs / 1000,
            startTimeMs,
            durationMs,
            duration: rec.audio.duration / 1000,
            name: rec.name,
            type: rec.type,
            rolloverFrom: rec.rolloverFrom,
            artworkUrl,
            currentOffset
          }
        }))
      } else {
        window.dispatchEvent(new CustomEvent('virtualplayer-activerecord', { detail: {} }))
      }
    }
  }

  // Referans (use-virtual-player): selector değişen değeri döndürmeli; () => true callback'ı tetiklemez (equals aynı kalır).
  unsubs.push(player.state.system.subscribe((s) => s.activeRecord, syncState, { notifyInSync: true }))
  const refreshForecast = () => {
    forecast.invalidate()
    syncState()
  }
  const controllers = player.state.controllers
  for (const key of ['playlists', 'specialPlaylists', 'userPlaylists']) {
    unsubs.push(controllers.playlist.state.subscribe((s) => s[key], refreshForecast, { notifyInSync: true }))
  }
  for (const key of ['ad', 'specialAd', 'stockAd']) {
    unsubs.push(controllers[key].state.subscribe((s) => s.schedules, refreshForecast, { notifyInSync: true }))
  }
  unsubs.push(controllers.prayerTime.state.subscribe((s) => s.times, refreshForecast, { notifyInSync: true }))
  unsubs.push(player.state.system.subscribe((s) => s.userInfo, refreshForecast, { notifyInSync: true }))
  unsubs.push(player.state.system.subscribe((s) => s.activePlaylist, syncState, { notifyInSync: true }))
  unsubs.push(player.state.system.subscribe((s) => s.volume, syncState, { notifyInSync: true }))

  // Gün sonu tetikleyicisi HER gün için kurulmalı; yalnızca ilk oynatıcıya
  // bağlanırsa devirden sonraki günlerde çalışmaz.
  if (typeof onDayEnd === 'function') {
    unsubs.push(player.state.system.subscribe(
      (s) => s.currentTime >= DAY,
      (isDayEnd) => {
        if (!isDayEnd) return
        // ÖNEMLİ: bu abonelik notifyInSync olduğu için #advance döngüsünün
        // içinden, state.commit() sırasında senkron çağrılıyor. Devri burada
        // yapmak, çalışmakta olan simülasyonun oynatıcısını kendi içinden yok
        // etmek demek. Bir sonraki makro göreve bırakıyoruz.
        setTimeout(onDayEnd, 0)
      },
      { notifyInSync: true }
    ))
  }

  const dispose = () => {
    disposed = true
    forecast.dispose()
    timers.forEach((t) => { try { clearTimeout(t); clearInterval(t) } catch (_) {} })
    timers.length = 0
    unsubs.forEach((fn) => { try { typeof fn === 'function' && fn() } catch (_) {} })
    unsubs.length = 0
    try { player.stopRealtimeSimulation() } catch (_) {}
  }

  // Referans (React): periyodik fastForwardTo yok; VP startRealtimeSimulation() içinde tek sefer getLocalTime() % DAY'e sarıyor, sonra setTimeout ile senkron kalıyor.
  const ready = player.readyPromise.then(() => {
    if (disposed) return player
    appliedProgram = programmeSignature(player.state)
    player.startRealtimeSimulation()
    started = true
    syncState()
    timers.push(setTimeout(syncState, 500))
    timers.push(setTimeout(syncState, 1500))
    timers.push(setInterval(syncState, 1000))
    return player
  })

  return { player, dispose, ready }
}

async function initVirtualPlayer(userId) {
  if (!userId) return Promise.reject(new Error('userId gerekli'))

  // Service Worker'ı hemen aktifleştir: parçalar locale cache'ten çalınsın, ağ gecikmesi olmasın
  try {
    await FileCacheManager.activate()
  } catch (e) {
    console.warn('[VP] FileCacheManager.activate:', e)
  }

  // Renderer'ın istemcisi varsa onu kullan: tek oturum, tek yenileme, tek zaman aşımı sarmalayıcısı.
  // (İki ayrı GoTrueClient aynı yenileme jetonunu yarıştırıyordu.)
  const client = (typeof window !== 'undefined' && window.supabaseClient)
    ? window.supabaseClient
    : createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: false
        },
        global: (typeof window !== 'undefined' && window.__aiApiFetch) ? { fetch: window.__aiApiFetch } : undefined
      })

  const indexedDBStorage = createIndexedDBStorage()
  const persistStorage = createJSONStorage(() => indexedDBStorage)
  if (!persistStorage) return Promise.reject(new Error('persistStorage oluşturulamadı'))

  let current = null
  let rolling = false

  function startDay(startOfDay, carry) {
    if (current) {
      try { current.dispose() } catch (_) {}
      current = null
    }
    // Yeni günün akışı sıfırdan hesaplansın; dünün listesi taşınmasın.
    _activeStartOfDay = startOfDay
    current = buildPlayerForDay(userId, client, persistStorage, startOfDay, carry, maybeRollOver)
    return current.ready
  }

  // Gün gerçekten değiştiyse oynatıcıyı yeniden kur.
  // Yerel gün kontrolü şart: simülasyon yerel gece yarısından birkaç ms önce
  // DAY'e ulaşırsa, tarih hâlâ eski gün olacağı için koşulsuz yeniden kurmak
  // sonsuz döngü yaratırdı.
  function maybeRollOver() {
    if (rolling) return
    const today = getLocalStartOfDay()
    if (_activeStartOfDay != null && today === _activeStartOfDay) {
      const untilMidnight = DAY - getDeviceTimeMs()
      if (untilMidnight <= 2000) setTimeout(maybeRollOver, untilMidnight + 50)
      return
    }

    rolling = true
    let carry = null
    try {
      const sys = current && current.player.state.system.snapshot()
      const pb = current && current.player.state.controllers.playback.state.snapshot()
      // desiredVolume asıl kaynak; yoksa system.volume.
      const v = (pb && pb.desiredVolume != null) ? pb.desiredVolume : (sys ? sys.volume : null)
      const lastRecord = typeof window === 'undefined' ? null : window.playerState?.activeRecord
      carry = {
        volume: v != null ? v : null,
        lists: current ? snapshotListsForCarry(current.player) : null,
        record: createRolloverRecord(lastRecord, playingRemainingMs() > 0)
      }
    } catch (_) {}
    startDay(today, carry)
      .catch((e) => console.warn('[VP] gün devri:', e))
      .then(() => { rolling = false }, () => { rolling = false })
  }

  // Tetikleyici 1: simülasyon gün sonuna ulaştı.
  // Tetikleyici 2: dakikalık kontrol — DAY olayı kaçarsa, cihaz uykuya girip
  // uyanırsa veya saat elle değiştirilirse yine de yakalanır.
  const dayWatch = setInterval(maybeRollOver, 60 * 1000)
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', () => {
      clearInterval(dayWatch)
      if (current) { try { current.dispose() } catch (_) {} }
    })
  }

  return startDay(getLocalStartOfDay(), null)
}

if (typeof window !== 'undefined') {
  window.initVirtualPlayer = initVirtualPlayer
}
// snapshotToPlayerState test edilebilsin diye disa aciliyor (IIFE derlemesinde davranisi degistirmez)
export { initVirtualPlayer, snapshotToPlayerState, createScheduleCache, createRolloverRecord, reconcileDay }
