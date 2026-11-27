/**
 * KEMPING BOCAH — Penghubung website ke Google Drive (Google Apps Script)
 *
 * CARA PASANG (sekali saja):
 * 1. Buka https://script.google.com  →  "Proyek baru".
 * 2. Hapus isi bawaan, tempel seluruh isi file ini.
 * 3. Ganti ADMIN_TOKEN di bawah dengan kata sandi admin pilihan Anda.
 *    (Kata sandi ini yang dipakai untuk masuk ke dashboard admin website.)
 * 4. Klik "Terapkan" (Deploy) → "Deployment baru" → jenis "Aplikasi web".
 *      - Jalankan sebagai (Execute as): Saya (Me)
 *      - Yang memiliki akses (Who has access): Siapa saja (Anyone)
 *    Setujui izin akses Google Drive saat diminta.
 * 5. Salin "URL aplikasi web" (berakhiran /exec), lalu tempel ke baris
 *    const DRIVE_API_URL = "..."  di file kemping-bocah.html.
 *
 * Setiap kali Anda mengubah script ini, buat "Deployment baru" / versi baru agar berlaku.
 *
 * ISI FOLDER DRIVE YANG DIBUAT OTOMATIS:
 *   content.json  → seluruh konten website (teks, daftar catatan, dll.)
 *   kiriman/      → kiriman pengunjung yang belum disetujui (teks + foto, bersifat privat)
 *   media/        → foto yang sudah disetujui / diunggah admin (dibuka lewat tautan)
 */

const FOLDER_ID   = '1vvtFdudDpCTbLWV0milEgGCAtkVDohea';
const ADMIN_TOKEN = 'GANTI-DENGAN-KATA-SANDI-ADMIN-ANDA';

/* ---------------- Pintu masuk ---------------- */

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || '';
  if (action === 'content') {
    const f = findFile_(root_(), 'content.json');
    const content = f ? JSON.parse(f.getBlob().getDataAsString()) : null;
    return out_({ ok: true, content: content });
  }
  return out_({ ok: true, msg: 'Kemping Bocah API aktif' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const d = JSON.parse(e.postData.contents);
    lock.waitLock(20000);
    return out_(route_(d));
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function route_(d) {
  switch (d.action) {
    case 'submit':          return submit_(d);                       // publik (pengunjung)
    case 'ping':            need_(d); return { ok: true };
    case 'listSubmissions': need_(d); return list_();
    case 'approve':         need_(d); return approve_(d.id);
    case 'reject':          need_(d); return reject_(d.id);
    case 'saveContent':     need_(d); return saveContent_(d.content);
    case 'uploadPhoto':     need_(d); return uploadPhoto_(d.dataUrl);
  }
  return { ok: false, error: 'Aksi tidak dikenal' };
}

function need_(d) {
  if (!d.token || d.token !== ADMIN_TOKEN) throw new Error('Kata sandi admin salah');
}

/* ---------------- Kiriman pengunjung ---------------- */

function submit_(d) {
  const name  = String(d.name  || '').trim().slice(0, 60);
  const title = String(d.title || '').trim().slice(0, 80);
  const story = String(d.story || '').trim().slice(0, 700);
  if (name.length < 2 || story.length < 20) return { ok: false, error: 'Data belum lengkap' };

  const folder = sub_('kiriman');
  const id = Utilities.getUuid().slice(0, 8) + Date.now().toString(36);
  const photoIds = [];
  (d.photos || []).slice(0, 3).forEach(function (p, i) {
    const f = savePhoto_(p, folder, id + '_' + (i + 1) + '.jpg', false);
    if (f) photoIds.push(f.getId());
  });
  folder.createFile(id + '.json', JSON.stringify({
    id: id, name: name, title: title, story: story,
    date: new Date().toISOString(), photoIds: photoIds
  }), MimeType.PLAIN_TEXT);
  return { ok: true };
}

function list_() {
  const it = sub_('kiriman').getFiles();
  const out = [];
  while (it.hasNext()) {
    const f = it.next();
    if (!/\.json$/.test(f.getName())) continue;
    let s;
    try { s = JSON.parse(f.getBlob().getDataAsString()); } catch (e) { continue; }
    s.photos = (s.photoIds || []).map(function (pid) {
      try {
        const b = DriveApp.getFileById(pid).getBlob();
        return 'data:' + b.getContentType() + ';base64,' + Utilities.base64Encode(b.getBytes());
      } catch (e) { return null; }
    }).filter(Boolean);
    delete s.photoIds;
    out.push(s);
  }
  out.sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); });
  return { ok: true, submissions: out.slice(0, 50) };
}

function approve_(id) {
  const f = findFile_(sub_('kiriman'), safeId_(id) + '.json');
  if (!f) return { ok: false, error: 'Kiriman tidak ditemukan' };
  const s = JSON.parse(f.getBlob().getDataAsString());
  const media = sub_('media');
  const urls = (s.photoIds || []).map(function (pid) {
    try {
      const file = DriveApp.getFileById(pid);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      file.moveTo(media);
      return photoUrl_(pid);
    } catch (e) { return null; }
  }).filter(Boolean);
  f.setTrashed(true);
  return { ok: true, submission: { id: s.id, name: s.name, title: s.title, story: s.story, date: s.date, photos: urls } };
}

function reject_(id) {
  const folder = sub_('kiriman');
  const f = findFile_(folder, safeId_(id) + '.json');
  if (!f) return { ok: true };
  try {
    const s = JSON.parse(f.getBlob().getDataAsString());
    (s.photoIds || []).forEach(function (pid) { try { DriveApp.getFileById(pid).setTrashed(true); } catch (e) {} });
  } catch (e) {}
  f.setTrashed(true);
  return { ok: true };
}

/* ---------------- Konten & foto admin ---------------- */

function saveContent_(content) {
  if (!content || typeof content !== 'object') throw new Error('Konten tidak valid');
  const text = JSON.stringify(content);
  const f = findFile_(root_(), 'content.json');
  if (f) f.setContent(text); else root_().createFile('content.json', text, MimeType.PLAIN_TEXT);
  return { ok: true };
}

function uploadPhoto_(dataUrl) {
  const file = savePhoto_(dataUrl, sub_('media'), 'foto_' + Date.now() + '.jpg', true);
  if (!file) throw new Error('Foto tidak valid atau terlalu besar');
  return { ok: true, url: photoUrl_(file.getId()) };
}

/* ---------------- Pembantu ---------------- */

function savePhoto_(dataUrl, folder, name, makePublic) {
  const s = String(dataUrl || '');
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(s);
  if (!m || s.length > 2000000) return null;
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], name);
  const file = folder.createFile(blob);
  if (makePublic) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file;
}

function photoUrl_(id) { return 'https://drive.google.com/thumbnail?id=' + id + '&sz=w1200'; }
function safeId_(id)   { return String(id || '').replace(/[^A-Za-z0-9]/g, ''); }
function root_()       { return DriveApp.getFolderById(FOLDER_ID); }
function sub_(name) {
  const r = root_(), it = r.getFoldersByName(name);
  return it.hasNext() ? it.next() : r.createFolder(name);
}
function findFile_(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}
function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
