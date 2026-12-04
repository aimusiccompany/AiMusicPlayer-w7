/**
 * Yayın akışı regresyon testleri.
 *
 * Çalıştırma:  npm test
 *
 * Buradaki mantık (gün devri, çalan parçadan devam, ses seviyesi) müşteri
 * tarafında doğrudan yayını etkiliyor ve geçmişte birkaç kez sessizce kırıldı.
 * Değişiklik yapmadan önce ve sonra bu testleri çalıştırın.
 */
import { VirtualPlayerState } from '../node_modules/@ai-music-corp/virtual-player/dist/virtual-player-state.js';
import { VirtualPlayer } from '../node_modules/@ai-music-corp/virtual-player/dist/virtual-player.js';
import { PlaylistFetcher } from '../node_modules/@ai-music-corp/virtual-player/dist/fetchers/playlist-fetcher.js';
import { snapshotToPlayerState, createScheduleCache, createRolloverRecord, reconcileDay } from '../src/vp-init.js';

let gecti = 0;
let kaldi = 0;

function kontrol(ad, kosul, detay) {
  if (kosul) {
    gecti++;
    console.log('  GECTI  ' + ad);
  } else {
    kaldi++;
    console.log('  KALDI  ' + ad + (detay ? '  -> ' + detay : ''));
  }
}

const hms = (h, m, s = 0) => h * 3600000 + m * 60000 + s * 1000;

const sarkiA = {
  id: 'A', type: 'song', name: 'Onceki Sarki',
  startTime: hms(9, 12), endTime: hms(9, 19),
  audio: { url: 'https://x/a.mp3', duration: hms(0, 7) }, album: { name: 'Alb', coverUrl: null }
};
const reklam = {
  id: 'R', type: 'ad', name: 'Reklam',
  startTime: hms(9, 19), endTime: hms(9, 23, 33),
  audio: { url: 'https://x/r.mp3', duration: hms(0, 4, 33) }
};
const sarkiX = {
  id: 'X', type: 'song', name: 'X Sarkisi',
  startTime: hms(9, 23, 33), endTime: hms(9, 30, 33),
  audio: { url: 'https://x/x.mp3', duration: hms(0, 7) }, album: { name: 'Alb', coverUrl: null }
};
const akis = [sarkiA, reklam, sarkiX];

// ---------------------------------------------------------------------------
console.log('\n1) Yeniden baslatinca o an calan parcadan devam');
// Regresyon: getUpcomingSchedule klondan sonra history'yi temizliyordu; o an
// calan kayit listeye hic girmiyor ve siradaki parcanin saati bekleniyordu.
{
  const out = snapshotToPlayerState(
    { activeRecord: null }, { songPlayState: 'playing' }, null, null, null, null,
    akis, hms(9, 26)
  );
  kontrol('09:26 -> X Sarkisi secildi',
    out.activeRecord && out.activeRecord.id === 'X',
    out.activeRecord && out.activeRecord.id);
  kontrol('offset 2:27 (147 sn)', out.currentTime === 147, out.currentTime + ' sn');
  kontrol('calan index 2', out.currentTrackIndex === 2, String(out.currentTrackIndex));
  kontrol('liste gunun tamami (3 kayit)', out.playlist.length === 3, String(out.playlist.length));
}

// ---------------------------------------------------------------------------
console.log('\n2) Akis siniri durumlari');
{
  // Yayin baslamadan once: calan kayit yok ama liste dolu olmali
  const once = snapshotToPlayerState({}, {}, null, null, null, null, akis, hms(8, 0));
  kontrol('Yayin oncesi calan kayit yok', once.activeRecord === null);
  kontrol('Yayin oncesi liste yine de dolu', once.playlist.length === 3, String(once.playlist.length));

  // Tam parca sinirinda (X'in ilk ms'i)
  const sinir = snapshotToPlayerState({}, {}, null, null, null, null, akis, hms(9, 23, 33));
  kontrol('Parca basi sinirinda X secildi', sinir.activeRecord && sinir.activeRecord.id === 'X');
  kontrol('Parca basinda offset 0', sinir.currentTime === 0, String(sinir.currentTime));

  // Son kayit bittikten sonra: yayin bitti
  const sonra = snapshotToPlayerState({}, {}, null, null, null, null, akis, hms(23, 0));
  kontrol('Yayin bitince calan kayit yok', sonra.activeRecord === null);
}

// ---------------------------------------------------------------------------
console.log('\n3) clone() history\'yi koruyor, mukerrer kayit uretmiyor');
// getUpcomingSchedule artik history'yi temizlemiyor; bu ancak klonlama mukerrer
// kayit uretmiyorsa guvenli.
{
  const rec = {
    id: 'A', type: 'song', startTime: hms(9, 12), endTime: hms(9, 19),
    name: 'Calan', audio: { url: 'https://x/a.mp3', duration: hms(0, 7) }
  };
  const st = new VirtualPlayerState({
    system: { userId: 'u', currentTime: hms(9, 15), deltaTime: 0, activeRecord: rec, mode: 'streaming' },
    controllers: { playback: { history: [rec], songQueue: [], nextSongIndex: 0, songPlayState: 'playing' } }
  });
  const oncekiUzunluk = st.controllers.playback.state.snapshot().history.length;
  const klon = st.clone();
  const sonrakiUzunluk = klon.controllers.playback.state.snapshot().history.length;
  kontrol('history klonda korunuyor', sonrakiUzunluk === oncekiUzunluk && sonrakiUzunluk === 1,
    oncekiUzunluk + ' -> ' + sonrakiUzunluk);
  kontrol('calan kayit klonda mevcut',
    klon.controllers.playback.state.snapshot().history[0].id === 'A');
}

// ---------------------------------------------------------------------------
console.log('\n4) Gun devrinde ses seviyesi korunuyor');
// Regresyon: gece 00:00'da ses %50 iken %100'e firliyordu. Kutuphanede
// userVolume/userMuted diye bir alan YOK; ses system.volume + desiredVolume.
{
  const SES = 0.5;

  const yanlis = new VirtualPlayerState({ system: { mode: 'cached', userMuted: false, userVolume: SES } });
  kontrol('userVolume yok sayiliyor (eski hata ureniyor)',
    yanlis.system.snapshot().volume === 1, String(yanlis.system.snapshot().volume));

  const dogru = new VirtualPlayerState({ system: { mode: 'cached', volume: SES } });
  dogru.controllers.playback.setDesiredVolume(SES);
  kontrol('system.volume tasiniyor', dogru.system.snapshot().volume === SES);
  // desiredVolume de yazilmali: playback.update() her turda system.volume'u
  // desiredVolume'a cekiyor; yazilmazsa ilk tick sesi 1'e geri dondururdu.
  kontrol('desiredVolume tasiniyor',
    dogru.controllers.playback.state.snapshot().desiredVolume === SES);
}

// ---------------------------------------------------------------------------
console.log('\n5) Kutuphanenin canli kaydi asil kaynaktir (yeni oynatici ile ayni)');
{
  // Cizelge bos/eski olsa bile kutuphanenin gercek kaydi calinir
  const canli = snapshotToPlayerState(
    { activeRecord: sarkiX, status: 'idle' }, { songPlayState: 'playing' }, null, null, null, null,
    [], hms(9, 26)
  );
  kontrol('Cizelge bosken canli kayit X calinir', canli.activeRecord && canli.activeRecord.id === 'X',
    canli.activeRecord && canli.activeRecord.id);
  kontrol('Canli kaydin offseti cihaz saatine gore (147 sn)', canli.currentTime === 147, canli.currentTime + ' sn');

  // Cizelge eski (program degisti): cizelgedeki slot A, kutuphane X caliyor -> X
  const eskiCizelge = [Object.assign({}, sarkiA, { startTime: hms(9, 23, 33), endTime: hms(9, 30, 33) })];
  const canli2 = snapshotToPlayerState(
    { activeRecord: sarkiX }, {}, null, null, null, null, eskiCizelge, hms(9, 26)
  );
  kontrol('Cizelge ile kutuphane ayrisirsa kutuphane kazanir', canli2.activeRecord && canli2.activeRecord.id === 'X',
    canli2.activeRecord && canli2.activeRecord.id);

  // Canli kayit listedeki yerini baslangic saatiyle bulur
  const canli3 = snapshotToPlayerState({ activeRecord: sarkiX }, {}, null, null, null, null, akis, hms(9, 26));
  kontrol('Canli kaydin liste indeksi 2', canli3.currentTrackIndex === 2, String(canli3.currentTrackIndex));
}

console.log('\n6) Kutuphane takildiysa cizelgedeki slota dusulur');
{
  // Kutuphanenin kaydi 09:19\'da bitmis ama hala activeRecord olarak duruyor (dongu takildi)
  const takili = snapshotToPlayerState({ activeRecord: sarkiA }, {}, null, null, null, null, akis, hms(9, 26));
  kontrol('Bayat canli kayit yerine slot X secildi', takili.activeRecord && takili.activeRecord.id === 'X',
    takili.activeRecord && takili.activeRecord.id);
  // Yayin bitmis, canli kayit yok, slot yok -> kayit yok
  const bitti = snapshotToPlayerState({ activeRecord: undefined }, {}, null, null, null, null, akis, hms(23, 0));
  kontrol('Yayin bitince kayit yok', bitti.activeRecord === null);
}

// ---------------------------------------------------------------------------
console.log('\n7) Tam saatli özel anons');
{
  const startTime = hms(10, 0);
  const duration = 5000;
  const st = new VirtualPlayerState({
    system: { userId: 'test', mode: 'streaming', currentTime: startTime - 1, activeRecord: sarkiA }
  });
  const special = st.controllers.specialAd;
  special.state.unsafeDirectModify({
    schedules: [{
      id: 'schedule', name: 'Tam saat', method: 'exact', interval: 10000,
      startTime, endTime: startTime + 10000 + duration,
      specialAd: { id: 'announcement', audios: [{ name: 'Anons', url: 'https://x/special.mp3', duration }] }
    }]
  });
  const player = new VirtualPlayer({ state: st });
  kontrol('Son tekrar zaman aralığına tam sığdığında çizelgede kalır',
    special.state.snapshot().fixedScheduleTimeline.length === 2);
  player.fastForwardTo(startTime);
  kontrol('Tam saatte şarkıdan özel anonsa geçilir',
    st.system.snapshot().activeRecord?.type === 'specialAd');
  player.fastForwardTo(startTime + 10000);
  kontrol('Aynı ses dosyası sonraki zamanında yeniden etkinleşir',
    st.system.snapshot().activeRecord?.startTime === startTime + 10000);
}

console.log('\n8) Normal reklam, program değişikliği ve gece devri');
{
  const startTime = hms(14, 0);
  const st = new VirtualPlayerState({ system: { userId: 'normal-ad', currentTime: startTime - 1, mode: 'streaming' } });
  st.controllers.ad.state.unsafeDirectModify({ schedules: [{
    id: 'ad-slot', name: 'Normal', method: 'exact', startTime, endTime: startTime + 5000,
    ad: { id: 'ad', name: 'Normal', audios: [{ name: 'Test', url: 'https://x/ad.mp3', duration: 5000 }] }
  }] });
  new VirtualPlayer({ state: st }).fastForwardTo(startTime);
  kontrol('Normal reklam zaman aralığına tam sığdığında çalınır',
    st.system.snapshot().activeRecord?.type === 'ad');

  let refresh;
  globalThis.requestIdleCallback = (callback) => { refresh = callback; };
  let result = [sarkiA];
  let updates = 0;
  const cache = createScheduleCache(() => result, () => { updates++; });
  cache.read();
  refresh();
  result = [{ ...sarkiA, startTime }];
  cache.invalidate();
  kontrol('Değişiklik sonrası eski çizelge güncel sayılmaz', !cache.read().current);
  refresh();
  kontrol('Aynı sayıda kayıtla yeni saat uygulanır', cache.read().value[0].startTime === startTime);
  result = [];
  cache.invalidate();
  cache.read();
  refresh();
  kontrol('Başarılı boş sonuç eski listeyi temizler', cache.read().current && !cache.read().value.length);
  cache.invalidate();
  cache.read();
  cache.dispose();
  refresh();
  kontrol('Kapanan günün bekleyen çizelge işlemi iptal olur', updates === 3);
  delete globalThis.requestIdleCallback;

  const lateSong = { ...sarkiA, startTime: hms(23, 59), endTime: hms(24, 6) };
  const carried = createRolloverRecord(lateSong, true);
  kontrol('Gece yarısını aşan şarkı kalan süresiyle taşınır', carried.startTime === 0 &&
    carried.rolloverFrom === lateSong.startTime && carried.audio.duration === hms(0, 6) && carried.endTime == null);
  kontrol('Bitmiş ses ve reklam gece devrinde taşınmaz',
    !createRolloverRecord(lateSong, false) && !createRolloverRecord({ ...lateSong, type: 'ad' }, true));

  const midnight = new VirtualPlayerState({ system: {
    currentTime: 0, userId: 'midnight', mode: 'streaming', activeRecord: carried
  } });
  const midnightPlayer = new VirtualPlayer({ state: midnight });
  midnightPlayer.fastForwardTo(hms(0, 5));
  kontrol('Yeni gün simülasyonu taşınan şarkıyı bitimine kadar korur',
    midnight.system.snapshot().activeRecord?.id === carried.id);
  midnightPlayer.fastForwardTo(hms(0, 6, 1));
  kontrol('Taşınan şarkı kalan süresi dolunca sona erer', !midnight.system.snapshot().activeRecord);
}

async function testPartialSchedule() {
  console.log('\n9) Kısmi program yanıtı');
  const slot = (id, start_time, end_time) => ({ playlist_id: id, start_time, end_time, playlist: { name: id } });
  const schedules = [slot('early', 6, 14), slot('middle', 14, 17), slot('late', 17, 23)];
  let failed = true;
  const client = { rpc(name, params) { return { async select() {
    if (name === 'get_playlist_schedules') return { data: schedules };
    if (failed && params.p_playlist_id === 'middle') throw Object.assign(new Error('Fixture'), { code: 'TEST' });
    return { data: [{ name: params.p_playlist_id, duration: 1000, url: 'https://x/song.mp3' }] };
  } }; } };
  const fetcher = new PlaylistFetcher({ userId: 'partial', startOfDay: 0 });
  const partial = await fetcher.fetchFromRemote(0, client);
  kontrol('Ağ hatasında diğer program blokları çalışır ve erken yenileme işaretlenir',
    partial.retrySoon && partial.data.map((p) => p.id).join(',') === 'early,late');
  failed = false;
  const complete = await fetcher.fetchFromRemote(0, client, { ...partial, checkedAt: 1 });
  kontrol('Bağlantı döndüğünde eksik blok geri gelir', !complete.retrySoon && complete.data.length === 3);
  failed = true;
  schedules[1].start_time = 15;
  const retained = await fetcher.fetchFromRemote(0, client, { ...complete, checkedAt: 1 });
  kontrol('Kısmi hatada mevcut şarkılar güncellenen programa taşınır',
    retained.retrySoon && retained.data[1].startTime === 15 && retained.data[1].songs[0].name === 'middle');

  const base = { ...complete.data[1], startTime: 0, endTime: 60000 };
  const state = new VirtualPlayerState({
    system: { userId: 'same-id', currentTime: 0, mode: 'streaming' },
    controllers: { playlist: { playlists: [base] } }
  });
  const player = new VirtualPlayer({ state });
  player.fastForwardTo(500);
  state.controllers.playlist.state.unsafeDirectModify({
    playlists: [{ ...base, endTime: 90000, scheduleSignature: 'different tracks' }]
  });
  player.fastForwardTo(1000);
  kontrol('Aynı kimlikli program değişikliği canlı oynatıcıya uygulanır',
    state.system.snapshot().activePlaylist?.endTime === 90000 &&
    state.system.snapshot().activePlaylist?.scheduleSignature === 'different tracks');
}

function testLateProgrammeRecovery() {
  console.log('\n10) Geç gelen program için panel ve cihaz eşleşmesi');
  const songs = ['One', 'Two', 'Three'].map((name, index) => ({
    id: name, name, audio: { name, url: 'https://x/' + name, duration: (181 + index * 33) * 1000 }
  }));
  const playlist = { id: 'afternoon', name: 'Afternoon', type: 'standard',
    startTime: hms(14, 0), endTime: hms(17, 0), songs };
  const ads = ['A', 'B'].map((id, index) => ({
    id, name: id, method: 'interleaved', startTime: hms(14, 0), endTime: hms(17, 0), interval: 60000,
    ad: { id, name: id, audios: [{ name: id, url: 'https://x/ad-' + id, duration: (25 + index * 6) * 1000 }] }
  }));
  function makePlayer(playlists) {
    const state = new VirtualPlayerState({
      system: { userId: 'goksu-fixture', currentTime: 0, mode: 'streaming' },
      controllers: { playlist: { playlists }, ad: { schedules: ads } }
    });
    return new VirtualPlayer({ state });
  }
  const panel = makePlayer([playlist]);
  const device = makePlayer([]);
  const time = hms(15, 18, 41);
  panel.fastForwardTo(time);
  device.fastForwardTo(hms(14, 41));
  device.state.controllers.playlist.state.unsafeDirectModify({ playlists: [playlist] });
  device.fastForwardTo(time);
  const active = (player) => {
    const record = player.state.system.snapshot().activeRecord;
    return record && [record.type, record.id, record.startTime].join('|');
  };
  kontrol('Eski davranışta geç gelen blok panelden farklı kayıt üretir', active(device) !== active(panel));
  reconcileDay(device.state);
  kontrol('Yeniden hesaplama panelle aynı kayıt ve başlangıç saatini seçer',
    active(device) != null && active(device) === active(panel));
  panel.fastForwardTo(hms(15, 35));
  device.fastForwardTo(hms(15, 35));
  const history = (player) => player.state.controllers.playback.state.snapshot().history
    .map(({ type, id, startTime, endTime }) => [type, id, startTime, endTime]);
  kontrol('Sonraki şarkılar ve reklamlar aynı sırada ve saatlerde devam eder',
    JSON.stringify(history(panel)) === JSON.stringify(history(device)));
}

testPartialSchedule().then(() => {
  testLateProgrammeRecovery();
  console.log('\n' + gecti + ' gecti, ' + kaldi + ' kaldi');
  process.exit(kaldi === 0 ? 0 : 1);
}).catch((error) => {
  console.error(error);
  process.exit(1);
});
