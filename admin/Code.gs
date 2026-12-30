/**
 * Student World Vietnam — Admin API (Apps Script Web App)
 *
 * admin.html tĩnh trên GitHub Pages gọi API này bằng POST text/plain
 * (tránh CORS preflight). Mọi action đều phải có Google ID token;
 * server xác thực aud/iss/email_verified/exp với Google rồi kiểm tra
 * whitelist. Không mật khẩu cứng, không tin email client tự khai.
 *
 * Schema Gemini Carbon High (tích hợp thực tế, tương thích Sheet cũ):
 * - ID/slug bất biến; audit created/updated/deleted; xóa mềm.
 * - clientReqId + dedupe hash chống gửi trùng; LockService mọi ghi.
 * - Events publish bắt buộc banner + alt + endAt > startAt; trạng thái
 *   upcoming/past suy ra từ endAt theo Asia/Ho_Chi_Minh.
 * - Scholarships giữ nguyên 287 dòng/cột cũ, chỉ nối thêm cột schema ở cuối.
 * - Images chỉ JPEG/PNG/WebP ≤2MB, kiểm tra magic bytes + kích thước,
 *   SHA-256 chống trùng; client vẽ lại canvas nên EXIF bị loại bỏ.
 * - Mọi chuỗi ghi Sheet đều sanitize chống formula injection.
 */

var ADMIN_EMAILS = ['nhat@studentworld.com.au', 'nndang31@gmail.com'];
var ADMIN_SPREADSHEET_ID = '1qJ33KcQARzttUwHEpGGonYLaW7U15on5rqLiaZcZaag';
var ADMIN_SCHOLARSHIP_SHEET = 'Học bổng';
var ADMIN_EVENTS_SHEET = '_Events';
var ADMIN_IMAGES_SHEET = '_Images';
var ADMIN_REQUESTS_SHEET = '_AdminRequests';
var ADMIN_AUDIT_SHEET = '_AuditLog';
var ADMIN_IMAGE_FOLDER = 'Student World Website Images';
var ADMIN_TIME_ZONE = 'Asia/Ho_Chi_Minh';
var ADMIN_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
var ADMIN_MAX_BODY_CHARS = 3500000;

/* Cột cũ giữ nguyên thứ tự; cột schema mới chỉ nối ở cuối. */
var EVENT_HEADERS = ['id', 'title', 'statusOverride', 'startAt', 'endAt', 'location',
  'imageUrl', 'description', 'registerUrl', 'visible', 'updatedAt', 'updatedBy',
  'slug', 'publishStatus', 'bannerAlt', 'createdAt', 'createdBy',
  'deletedAt', 'deletedBy', 'clientReqId', 'dedupeHash'];
var IMAGE_HEADERS = ['id', 'driveFileId', 'kind', 'name', 'url', 'mimeType',
  'sizeBytes', 'width', 'height', 'alt', 'sha256', 'status',
  'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'deletedAt', 'deletedBy',
  'clientReqId', 'dedupeHash'];
var REQUEST_HEADERS = ['clientReqId', 'action', 'actor', 'dedupeHash',
  'entityType', 'entityId', 'resultJson', 'createdAt'];
var AUDIT_HEADERS = ['at', 'actor', 'action', 'entityType', 'entityId',
  'clientReqId', 'dedupeHash', 'summary'];
var SCHOLARSHIP_EXTRA_HEADERS = ['Slug', 'Trạng thái xuất bản', 'Ưu tiên',
  'Loại hạn nộp', 'Ngày tạo', 'Người tạo', 'Ngày cập nhật', 'Người cập nhật',
  'Ngày xóa', 'Người xóa', 'Client request ID', 'Dedupe hash'];

function doGet() {
  return apiJson_({ ok: true, service: 'Student World Admin API' });
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) || '{}';
    if (raw.length > ADMIN_MAX_BODY_CHARS) throw new Error('Dữ liệu gửi lên quá lớn.');
    var body = JSON.parse(raw);
    var email = verifyIdToken_(body.idToken);
    var action = String(body.action || '');
    var payload = body.payload || {};
    var clientReqId = clean_(body.clientReqId || payload.clientReqId, 120);
    var writeActions = {
      saveEvent: true, deleteEvent: true, restoreEvent: true,
      saveScholarship: true, deleteScholarship: true, restoreScholarship: true,
      uploadImage: true, deleteImage: true
    };
    var result;

    if (action === 'getAdminData') {
      result = withAdminLock_(function () {
        ensureAdminSchema_();
        return {
          email: email,
          events: listEvents_(),
          scholarships: listScholarships_(),
          images: listImages_()
        };
      });
    } else if (writeActions[action]) {
      if (!clientReqId) throw new Error('Thiếu clientReqId chống gửi trùng.');
      result = withAdminLock_(function () {
        ensureAdminSchema_();
        var dedupeHash = requestDedupeHash_(action, payload);
        var previous = findRequest_(clientReqId);
        if (previous) {
          if (previous.actor !== email || previous.action !== action ||
              previous.dedupeHash !== dedupeHash) {
            throw new Error('clientReqId đã được dùng cho một yêu cầu khác.');
          }
          var cached = JSON.parse(previous.resultJson || '{}');
          cached.deduplicated = true;
          return augmentWriteResult_(action, cached);
        }

        var out;
        if (action === 'saveEvent') out = saveEvent_(payload, email, clientReqId);
        else if (action === 'deleteEvent') out = deleteEvent_(payload, email, clientReqId);
        else if (action === 'restoreEvent') out = restoreEvent_(payload, email, clientReqId);
        else if (action === 'saveScholarship') out = saveScholarship_(payload, email, clientReqId);
        else if (action === 'deleteScholarship') out = deleteScholarship_(payload, email, clientReqId);
        else if (action === 'restoreScholarship') out = restoreScholarship_(payload, email, clientReqId);
        else if (action === 'uploadImage') out = uploadImage_(payload, email, clientReqId);
        else if (action === 'deleteImage') out = deleteImage_(payload, email, clientReqId);

        recordRequest_(clientReqId, action, email, dedupeHash, out);
        return augmentWriteResult_(action, out);
      });
    } else {
      throw new Error('Action không hợp lệ.');
    }
    result.ok = true;
    return apiJson_(result);
  } catch (err) {
    return apiJson_({ ok: false, error: String(err && err.message || err) });
  }
}

function apiJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function withAdminLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- Auth: GIS ID token, xác thực phía server ---------- */

function verifyIdToken_(idToken) {
  if (!idToken || typeof idToken !== 'string' || idToken.length > 4000) {
    throw new Error('Chưa đăng nhập. Hãy đăng nhập Google trong trang admin.');
  }
  var clientId = PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID');
  if (!clientId) throw new Error('Server chưa cấu hình GOOGLE_CLIENT_ID.');
  var cache = CacheService.getScriptCache();
  var cacheKey = 'tok-' + sha256Hex_(idToken).slice(0, 180);
  var cachedEmail = cache.get(cacheKey);
  if (cachedEmail) return cachedEmail;

  var res = UrlFetchApp.fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    throw new Error('Phiên đăng nhập hết hạn. Hãy đăng nhập lại.');
  }
  var info = JSON.parse(res.getContentText());
  if (info.aud !== clientId) throw new Error('Token không dành cho trang admin này.');
  if (['accounts.google.com', 'https://accounts.google.com'].indexOf(String(info.iss || '')) < 0) {
    throw new Error('Token không do Google cấp.');
  }
  if (String(info.email_verified) !== 'true') throw new Error('Email Google chưa xác minh.');
  if (!Number(info.exp) || Number(info.exp) * 1000 <= Date.now()) {
    throw new Error('Phiên đăng nhập hết hạn. Hãy đăng nhập lại.');
  }
  var email = String(info.email || '').toLowerCase();
  if (!adminAllowed_(email)) {
    throw new Error('Tài khoản ' + email + ' không có quyền quản trị.');
  }
  var ttl = Math.min(300, Math.max(30, Number(info.exp) - Math.floor(Date.now() / 1000)));
  try { cache.put(cacheKey, email, ttl); } catch (e) {}
  return email;
}

function adminAllowed_(email) {
  return ADMIN_EMAILS.indexOf(String(email || '').toLowerCase()) >= 0;
}

/* ---------- Helpers: cell safety, hash, ngày giờ Việt Nam ---------- */

function adminBook_() { return SpreadsheetApp.openById(ADMIN_SPREADSHEET_ID); }
function nowVn_() {
  return Utilities.formatDate(new Date(), ADMIN_TIME_ZONE, 'yyyy-MM-dd HH:mm:ss');
}
function clean_(v, max) {
  return String(v == null ? '' : v).trim().slice(0, max || 2000);
}
function cleanUrl_(v) {
  var s = clean_(v, 1000);
  if (/^assets\/[A-Za-z0-9._\/-]+$/.test(s)) return s;
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : '';
}

/**
 * Chống formula injection: chuỗi bắt đầu =, +, -, @ (kể cả sau khoảng trắng/
 * tab/CR) được ghi dạng text bằng dấu nháy đơn dẫn đầu. Khi đọc, bỏ dấu
 * nháy đó để admin/public nhận lại đúng nội dung gốc.
 */
function safeCell_(v) {
  if (typeof v !== 'string') return v;
  return /^[\s\t\r\n]*[=+\-@]/.test(v) ? "'" + v : v;
}
function unsafeCell_(v) {
  var s = String(v == null ? '' : v);
  return /^'[\s\t\r\n]*[=+\-@]/.test(s) ? s.slice(1) : s;
}
function cellText_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, ADMIN_TIME_ZONE, "yyyy-MM-dd'T'HH:mm:ss'+07:00'");
  }
  return unsafeCell_(v).trim();
}

function sha256Hex_(value) {
  var bytes = typeof value === 'string'
    ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value);
  return bytes.map(function (b) {
    var n = (b + 256) % 256;
    return (n < 16 ? '0' : '') + n.toString(16);
  }).join('');
}

function stableStringify_(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(stableStringify_).join(',') + ']';
  }
  return '{' + Object.keys(value).sort().map(function (key) {
    return JSON.stringify(key) + ':' + stableStringify_(value[key]);
  }).join(',') + '}';
}

function requestDedupeHash_(action, payload) {
  var copy = {};
  Object.keys(payload || {}).forEach(function (key) {
    if (key !== 'clientReqId' && key !== 'idToken') copy[key] = payload[key];
  });
  if (action === 'uploadImage' && copy.dataUrl) {
    /* Không đưa base64 dài vào canonical JSON; hash nội dung ảnh là đủ. */
    copy.dataSha256 = sha256Hex_(String(copy.dataUrl));
    delete copy.dataUrl;
  }
  return sha256Hex_(action + '\n' + stableStringify_(copy));
}

function slug_(name) {
  return String(name || '').toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
    || ('item-' + Date.now().toString(36));
}
function validId_(id) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/.test(String(id || ''));
}

/**
 * Parse datetime-local/ISO. Không có offset = giờ Asia/Ho_Chi_Minh.
 * Trả epoch ms, hoặc NaN nếu ngày giờ không tồn tại.
 */
function parseVnDateTime_(value) {
  var s = clean_(value, 40);
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return NaN;
  var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  var hh = Number(m[4]), mi = Number(m[5]), ss = Number(m[6] || 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) return NaN;
  var utc = Date.UTC(y, mo - 1, d, hh, mi, ss);
  var check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 ||
      check.getUTCDate() !== d) return NaN;
  var offsetMinutes = 7 * 60;
  if (m[7] === 'Z') offsetMinutes = 0;
  else if (m[7]) {
    var sign = m[7].charAt(0) === '-' ? -1 : 1;
    var digits = m[7].slice(1).replace(':', '');
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  }
  return utc - offsetMinutes * 60000;
}
function formatVnIso_(ms) {
  return Utilities.formatDate(new Date(ms), ADMIN_TIME_ZONE,
    "yyyy-MM-dd'T'HH:mm:ss'+07:00'");
}
function normalizeVnDateTime_(value) {
  var ms = parseVnDateTime_(value);
  return isNaN(ms) ? '' : formatVnIso_(ms);
}
function eventStatusFromEnd_(endAt, startAt, nowMs) {
  var endMs = parseVnDateTime_(endAt || startAt);
  if (isNaN(endMs)) return 'upcoming';
  return endMs < (nowMs || Date.now()) ? 'past' : 'upcoming';
}

/* ---------- Schema migration tương thích ngược ---------- */

function ensureHeaders_(sheet, headers) {
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getRange(1, 1, 1, lastCol).getValues()[0]
    .map(function (h) { return String(h || '').trim(); });
  if (!existing.some(function (h) { return h; })) {
    sheet.getRange(1, 1, 1, headers.length)
      .setValues([headers.map(safeCell_)]);
    sheet.setFrozenRows(1);
    return headers.slice();
  }
  var missing = headers.filter(function (h) { return existing.indexOf(h) < 0; });
  if (missing.length) {
    sheet.getRange(1, existing.length + 1, 1, missing.length)
      .setValues([missing.map(safeCell_)]);
    existing = existing.concat(missing);
  }
  formatTextColumns_(sheet, existing);
  return existing;
}

var TEXT_FORMAT_HEADERS = {
  'id': true, 'slug': true, 'ID (không sửa)': true, 'Slug': true,
  'createdAt': true, 'updatedAt': true, 'deletedAt': true,
  'Ngày tạo': true, 'Ngày cập nhật': true, 'Ngày xóa': true,
  'clientReqId': true, 'Client request ID': true,
  'dedupeHash': true, 'Dedupe hash': true, 'sha256': true
};
function formatTextColumns_(sheet, headers) {
  var rows = Math.max(sheet.getMaxRows ? sheet.getMaxRows() : sheet.getLastRow(), 2);
  headers.forEach(function (header, i) {
    if (TEXT_FORMAT_HEADERS[header]) {
      sheet.getRange(2, i + 1, rows - 1, 1).setNumberFormat('@');
    }
  });
}

function sheetWithHeaders_(name, headers, create) {
  var book = adminBook_();
  var sh = book.getSheetByName(name);
  if (!sh) {
    if (!create) return null;
    sh = book.insertSheet(name);
  }
  ensureHeaders_(sh, headers);
  return sh;
}
function eventsSheet_() { return sheetWithHeaders_(ADMIN_EVENTS_SHEET, EVENT_HEADERS, true); }
function imagesSheet_() { return sheetWithHeaders_(ADMIN_IMAGES_SHEET, IMAGE_HEADERS, true); }
function requestsSheet_() { return sheetWithHeaders_(ADMIN_REQUESTS_SHEET, REQUEST_HEADERS, true); }
function auditSheet_() { return sheetWithHeaders_(ADMIN_AUDIT_SHEET, AUDIT_HEADERS, true); }

function scholarshipSheet_() {
  var sh = adminBook_().getSheetByName(ADMIN_SCHOLARSHIP_SHEET);
  if (!sh) throw new Error('Không tìm thấy tab Học bổng trong Sheet quản lý.');
  ensureHeaders_(sh, SCHOLARSHIP_EXTRA_HEADERS);
  return sh;
}

function ensureAdminSchema_() {
  eventsSheet_();
  imagesSheet_();
  requestsSheet_();
  auditSheet_();
  scholarshipSheet_();
}

function headerMap_(headers) {
  var col = {};
  headers.forEach(function (h, i) { if (h && col[h] === undefined) col[h] = i; });
  return col;
}
function sheetRows_(sheet) {
  var values = sheet.getDataRange().getValues();
  var headers = (values[0] || []).map(function (h) { return String(h || '').trim(); });
  return { values: values, headers: headers, col: headerMap_(headers) };
}
function rowGet_(data, row, header) {
  var i = data.col[header];
  return i === undefined ? '' : cellText_(row[i]);
}
function writeRowFields_(sheet, data, rowIndex, fields) {
  var width = Math.max(data.headers.length, sheet.getLastColumn());
  var row = rowIndex > 1
    ? sheet.getRange(rowIndex, 1, 1, width).getValues()[0]
    : new Array(width).fill('');
  Object.keys(fields).forEach(function (header) {
    var i = data.col[header];
    if (i !== undefined) row[i] = safeCell_(fields[header]);
  });
  if (rowIndex > 1) sheet.getRange(rowIndex, 1, 1, width).setValues([row]);
  else sheet.appendRow(row);
  return rowIndex > 1 ? rowIndex : sheet.getLastRow();
}

function audit_(actor, action, entityType, entityId, clientReqId, dedupeHash, summary) {
  var sh = auditSheet_();
  var data = sheetRows_(sh);
  writeRowFields_(sh, data, 0, {
    at: nowVn_(), actor: actor, action: action, entityType: entityType,
    entityId: entityId, clientReqId: clientReqId || '',
    dedupeHash: dedupeHash || '', summary: clean_(summary, 500)
  });
}

/* ---------- Idempotency ledger ---------- */

function findRequest_(clientReqId) {
  var sh = requestsSheet_();
  var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    if (rowGet_(data, data.values[r], 'clientReqId') === clientReqId) {
      return {
        action: rowGet_(data, data.values[r], 'action'),
        actor: rowGet_(data, data.values[r], 'actor'),
        dedupeHash: rowGet_(data, data.values[r], 'dedupeHash'),
        resultJson: rowGet_(data, data.values[r], 'resultJson')
      };
    }
  }
  return null;
}
function recordRequest_(clientReqId, action, actor, dedupeHash, result) {
  var minimal = {};
  ['id', 'slug', 'url', 'name', 'sha256', 'deduplicated', 'deleted'].forEach(function (k) {
    if (result[k] !== undefined) minimal[k] = result[k];
  });
  var sh = requestsSheet_();
  var data = sheetRows_(sh);
  writeRowFields_(sh, data, 0, {
    clientReqId: clientReqId,
    action: action,
    actor: actor,
    dedupeHash: dedupeHash,
    entityType: result.entityType || '',
    entityId: result.id || '',
    resultJson: JSON.stringify(minimal),
    createdAt: nowVn_()
  });
}
function augmentWriteResult_(action, result) {
  result = result || {};
  if (action === 'saveEvent' || action === 'deleteEvent' || action === 'restoreEvent') result.events = listEvents_();
  if (action === 'saveScholarship' || action === 'deleteScholarship' || action === 'restoreScholarship') {
    result.scholarships = listScholarships_();
  }
  if (action === 'uploadImage' || action === 'deleteImage') result.images = listImages_();
  return result;
}

/* ---------- Events ---------- */

function eventFromRow_(data, row) {
  var publishStatus = rowGet_(data, row, 'publishStatus').toUpperCase();
  if (!publishStatus) {
    publishStatus = rowGet_(data, row, 'visible').toUpperCase() === 'FALSE'
      ? 'DRAFT' : 'PUBLISHED';
  }
  var startAt = normalizeVnDateTime_(rowGet_(data, row, 'startAt')) ||
    rowGet_(data, row, 'startAt');
  var endAt = normalizeVnDateTime_(rowGet_(data, row, 'endAt')) ||
    rowGet_(data, row, 'endAt');
  return {
    id: rowGet_(data, row, 'id'),
    slug: rowGet_(data, row, 'slug'),
    title: rowGet_(data, row, 'title'),
    statusOverride: 'auto',
    status: eventStatusFromEnd_(endAt, startAt),
    publishStatus: publishStatus,
    startAt: startAt,
    endAt: endAt,
    location: rowGet_(data, row, 'location'),
    imageUrl: rowGet_(data, row, 'imageUrl'),
    bannerAlt: rowGet_(data, row, 'bannerAlt'),
    description: rowGet_(data, row, 'description'),
    registerUrl: rowGet_(data, row, 'registerUrl'),
    visible: publishStatus === 'PUBLISHED',
    createdAt: rowGet_(data, row, 'createdAt'),
    createdBy: rowGet_(data, row, 'createdBy'),
    updatedAt: rowGet_(data, row, 'updatedAt'),
    updatedBy: rowGet_(data, row, 'updatedBy'),
    deletedAt: rowGet_(data, row, 'deletedAt'),
    deletedBy: rowGet_(data, row, 'deletedBy'),
    clientReqId: rowGet_(data, row, 'clientReqId'),
    dedupeHash: rowGet_(data, row, 'dedupeHash')
  };
}

function listEvents_() {
  var sh = eventsSheet_();
  var data = sheetRows_(sh);
  var out = [];
  for (var r = 1; r < data.values.length; r++) {
    var ev = eventFromRow_(data, data.values[r]);
    if (ev.id && ev.title && !ev.deletedAt) out.push(ev);
  }
  out.sort(function (a, b) { return String(b.startAt).localeCompare(String(a.startAt)); });
  return out;
}

function assertNoConflict_(existing, input) {
  var expected = clean_(input && input.expectedUpdatedAt, 80);
  if (existing && expected && existing.updatedAt && expected !== existing.updatedAt) {
    throw new Error('CONFLICT: Dữ liệu đã được sửa ở tab khác. Hãy tải lại trước khi lưu để tránh ghi đè.');
  }
}
function restoreEvent_(input, email, clientReqId) {
  var id = clean_(input && input.id, 80);
  var sh = eventsSheet_(); var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var ev = eventFromRow_(data, data.values[r]);
    if (ev.id !== id) continue;
    writeRowFields_(sh, data, r + 1, {deletedAt:'',deletedBy:'',publishStatus:'DRAFT',visible:'FALSE',updatedAt:nowVn_(),updatedBy:email,clientReqId:clientReqId});
    audit_(email,'event.restore','event',id,clientReqId,ev.dedupeHash,ev.title);
    return {id:id,slug:ev.slug,entityType:'event',deleted:false};
  }
  throw new Error('Không tìm thấy sự kiện cần khôi phục.');
}
function restoreScholarship_(input, email, clientReqId) {
  var requestedId = clean_(input && input.id, 80); var requestedRow = Number(input && input.row) || 0;
  var sh = scholarshipSheet_(); var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var item = scholarshipFromRow_(data, data.values[r], r + 1);
    if (!((requestedId && item.id === requestedId) || (requestedRow > 1 && r + 1 === requestedRow))) continue;
    writeRowFields_(sh, data, r + 1, {'Ngày xóa':'','Người xóa':'','Trạng thái xuất bản':'DRAFT','Hiển thị':'FALSE','Ngày cập nhật':nowVn_(),'Người cập nhật':email,'Client request ID':clientReqId});
    audit_(email,'scholarship.restore','scholarship',item.id,clientReqId,item.dedupeHash,item.name);
    return {id:item.id,slug:item.slug,entityType:'scholarship',deleted:false};
  }
  throw new Error('Không tìm thấy trường cần khôi phục.');
}

function uniqueSlug_(base, taken) {
  var slug = base || 'item';
  var candidate = slug;
  var n = 2;
  while (taken[candidate]) candidate = slug + '-' + (n++);
  return candidate;
}

function saveEvent_(input, email, clientReqId) {
  input = input || {};
  var title = clean_(input.title, 200);
  if (!title) throw new Error('Hãy nhập tên sự kiện.');
  var startMs = parseVnDateTime_(input.startAt);
  if (isNaN(startMs)) throw new Error('Hãy chọn ngày giờ bắt đầu hợp lệ.');
  var endMs = input.endAt ? parseVnDateTime_(input.endAt) : NaN;
  if (input.endAt && isNaN(endMs)) throw new Error('Ngày giờ kết thúc không hợp lệ.');
  if (!isNaN(endMs) && endMs <= startMs) {
    throw new Error('Giờ kết thúc phải sau giờ bắt đầu.');
  }
  var publishStatus = clean_(input.publishStatus, 20).toUpperCase();
  if (!publishStatus) publishStatus = input.visible === false ? 'DRAFT' : 'PUBLISHED';
  if (['DRAFT', 'PUBLISHED'].indexOf(publishStatus) < 0) {
    throw new Error('Trạng thái xuất bản không hợp lệ.');
  }
  var imageUrl = cleanUrl_(input.imageUrl);
  var bannerAlt = clean_(input.bannerAlt || input.imageAlt, 180);
  if (publishStatus === 'PUBLISHED') {
    if (isNaN(endMs)) throw new Error('Sự kiện xuất bản phải có giờ kết thúc.');
    if (!imageUrl) throw new Error('Sự kiện xuất bản phải có ảnh banner.');
    if (!bannerAlt) throw new Error('Hãy nhập mô tả alt cho ảnh banner.');
  }

  var semantic = {
    title: title,
    startAt: formatVnIso_(startMs),
    endAt: isNaN(endMs) ? '' : formatVnIso_(endMs),
    location: clean_(input.location, 300),
    imageUrl: imageUrl,
    bannerAlt: bannerAlt,
    description: clean_(input.description, 2000),
    registerUrl: cleanUrl_(input.registerUrl),
    publishStatus: publishStatus
  };
  var dedupeHash = sha256Hex_('event\n' + stableStringify_(semantic));

  var sh = eventsSheet_();
  var data = sheetRows_(sh);
  var requestedId = clean_(input.id, 80);
  if (requestedId && !validId_(requestedId)) throw new Error('ID sự kiện không hợp lệ.');
  var rowIndex = 0;
  var existing = null;
  var takenSlugs = {};
  for (var r = 1; r < data.values.length; r++) {
    var ev = eventFromRow_(data, data.values[r]);
    if (!ev.id) continue;
    if (ev.slug) takenSlugs[ev.slug] = ev.id;
    if (requestedId && ev.id === requestedId) {
      rowIndex = r + 1;
      existing = ev;
    }
  }
  if (existing && existing.deletedAt) {
    throw new Error('Sự kiện đã xóa mềm, không sửa trực tiếp được.');
  }
  assertNoConflict_(existing, input);
  if (!existing) {
    /* Exact duplicate create: trả bản đã có thay vì tạo dòng thứ hai. */
    for (var q = 1; q < data.values.length; q++) {
      var dup = eventFromRow_(data, data.values[q]);
      if (dup.id && !dup.deletedAt && dup.dedupeHash === dedupeHash) {
        return {
          id: dup.id, slug: dup.slug, entityType: 'event',
          deduplicated: true
        };
      }
    }
  }

  var id = existing ? existing.id
    : (requestedId || ('ev-' + Date.now().toString(36) + '-' +
      Utilities.getUuid().slice(0, 8)));
  if (existing && takenSlugs[existing.slug] === id) delete takenSlugs[existing.slug];
  var slug = existing && existing.slug
    ? existing.slug
    : uniqueSlug_(slug_(input.slug || title), takenSlugs);
  var now = nowVn_();
  var fields = {
    id: id,
    title: title,
    statusOverride: 'auto',
    startAt: semantic.startAt,
    endAt: semantic.endAt,
    location: semantic.location,
    imageUrl: imageUrl,
    description: semantic.description,
    registerUrl: semantic.registerUrl,
    visible: publishStatus === 'PUBLISHED' ? 'TRUE' : 'FALSE',
    updatedAt: now,
    updatedBy: email,
    slug: slug,
    publishStatus: publishStatus,
    bannerAlt: bannerAlt,
    createdAt: existing && existing.createdAt ? existing.createdAt : now,
    createdBy: existing && existing.createdBy ? existing.createdBy : email,
    deletedAt: '',
    deletedBy: '',
    clientReqId: clientReqId,
    dedupeHash: dedupeHash
  };
  writeRowFields_(sh, data, rowIndex, fields);
  audit_(email, existing ? 'event.update' : 'event.create', 'event', id,
    clientReqId, dedupeHash, title);
  return { id: id, slug: slug, entityType: 'event' };
}

function deleteEvent_(input, email, clientReqId) {
  var id = clean_(input && input.id, 80);
  if (!id) throw new Error('Thiếu ID sự kiện cần xóa.');
  var sh = eventsSheet_();
  var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var ev = eventFromRow_(data, data.values[r]);
    if (ev.id !== id) continue;
    if (!ev.deletedAt) {
      writeRowFields_(sh, data, r + 1, {
        visible: 'FALSE',
        publishStatus: 'DRAFT',
        deletedAt: nowVn_(),
        deletedBy: email,
        updatedAt: nowVn_(),
        updatedBy: email,
        clientReqId: clientReqId
      });
      audit_(email, 'event.soft_delete', 'event', id, clientReqId,
        ev.dedupeHash, ev.title);
    }
    return { id: id, slug: ev.slug, entityType: 'event', deleted: true };
  }
  throw new Error('Không tìm thấy sự kiện cần xóa.');
}

/* ---------- Scholarships: tương thích 287 dòng hiện tại ---------- */

function inferDeadlineType_(deadline, explicit) {
  var type = clean_(explicit, 20).toUpperCase();
  if (['FIXED', 'ROLLING', 'UNKNOWN'].indexOf(type) >= 0) return type;
  var text = clean_(deadline, 120).toLowerCase();
  if (/rolling|quanh năm|liên tục|không có hạn|no deadline/.test(text)) return 'ROLLING';
  return text ? 'FIXED' : 'UNKNOWN';
}

function scholarshipFromRow_(data, row, rowIndex) {
  var visible = rowGet_(data, row, 'Hiển thị').toUpperCase() === 'TRUE';
  var publishStatus = rowGet_(data, row, 'Trạng thái xuất bản').toUpperCase();
  if (!publishStatus) publishStatus = visible ? 'PUBLISHED' : 'DRAFT';
  var deadline = rowGet_(data, row, 'Hạn nộp');
  var priority = Number(rowGet_(data, row, 'Ưu tiên'));
  return {
    row: rowIndex,
    id: rowGet_(data, row, 'ID (không sửa)'),
    slug: rowGet_(data, row, 'Slug') || rowGet_(data, row, 'ID (không sửa)'),
    name: rowGet_(data, row, 'Trường'),
    short: rowGet_(data, row, 'Viết tắt'),
    country: rowGet_(data, row, 'Quốc gia'),
    city: rowGet_(data, row, 'Thành phố'),
    scholarship: rowGet_(data, row, 'Học bổng'),
    valuePercent: rowGet_(data, row, 'Giá trị %'),
    level: rowGet_(data, row, 'Bậc học'),
    intake: rowGet_(data, row, 'Kỳ nhập học'),
    deadline: deadline,
    deadlineType: inferDeadlineType_(deadline, rowGet_(data, row, 'Loại hạn nộp')),
    details: rowGet_(data, row, 'Chi tiết / điều kiện'),
    imageUrl: rowGet_(data, row, 'Ảnh campus (URL/file)'),
    logoUrl: rowGet_(data, row, 'Logo (URL/file)'),
    sourceUrl: rowGet_(data, row, 'Nguồn xác minh'),
    publishStatus: publishStatus,
    priority: isNaN(priority) ? 0 : priority,
    visible: visible && publishStatus === 'PUBLISHED',
    createdAt: rowGet_(data, row, 'Ngày tạo'),
    createdBy: rowGet_(data, row, 'Người tạo'),
    updatedAt: rowGet_(data, row, 'Ngày cập nhật'),
    updatedBy: rowGet_(data, row, 'Người cập nhật'),
    deletedAt: rowGet_(data, row, 'Ngày xóa'),
    deletedBy: rowGet_(data, row, 'Người xóa'),
    clientReqId: rowGet_(data, row, 'Client request ID'),
    dedupeHash: rowGet_(data, row, 'Dedupe hash')
  };
}

function listScholarships_() {
  var sh = scholarshipSheet_();
  var data = sheetRows_(sh);
  var out = [];
  for (var r = 1; r < data.values.length; r++) {
    var item = scholarshipFromRow_(data, data.values[r], r + 1);
    if (item.name && !item.deletedAt) out.push(item);
  }
  return out;
}

function saveScholarship_(input, email, clientReqId) {
  input = input || {};
  var name = clean_(input.name, 200);
  var scholarship = clean_(input.scholarship, 300);
  if (!name) throw new Error('Hãy nhập tên trường.');
  if (!scholarship) throw new Error('Hãy nhập học bổng.');

  var valuePercent = clean_(input.valuePercent, 20);
  if (valuePercent && (!/^\d+(?:\.\d+)?$/.test(valuePercent) ||
      Number(valuePercent) < 0 || Number(valuePercent) > 100)) {
    throw new Error('Giá trị % phải là số từ 0 đến 100.');
  }
  var priority = input.priority === '' || input.priority == null
    ? 0 : Number(input.priority);
  if (!isFinite(priority) || Math.floor(priority) !== priority ||
      priority < 0 || priority > 100) {
    throw new Error('Ưu tiên phải là số nguyên từ 0 đến 100.');
  }
  var publishStatus = clean_(input.publishStatus, 20).toUpperCase();
  if (!publishStatus) publishStatus = input.visible ? 'PUBLISHED' : 'DRAFT';
  if (['DRAFT', 'PUBLISHED'].indexOf(publishStatus) < 0) {
    throw new Error('Trạng thái xuất bản không hợp lệ.');
  }
  var deadline = clean_(input.deadline, 120);
  var deadlineType = inferDeadlineType_(deadline, input.deadlineType);
  if (publishStatus === 'PUBLISHED' && deadlineType === 'FIXED' && !deadline) {
    throw new Error('Hạn cố định phải có ngày hạn nộp.');
  }
  var sourceUrl = cleanUrl_(input.sourceUrl);
  if (publishStatus === 'PUBLISHED' && !sourceUrl) {
    throw new Error('Học bổng xuất bản phải có link nguồn chính thức.');
  }

  var semantic = {
    name: name,
    short: clean_(input.short, 60),
    country: clean_(input.country, 80),
    city: clean_(input.city, 120),
    scholarship: scholarship,
    valuePercent: valuePercent,
    level: clean_(input.level, 80),
    intake: clean_(input.intake, 120),
    deadline: deadline,
    deadlineType: deadlineType,
    details: clean_(input.details, 2000),
    imageUrl: cleanUrl_(input.imageUrl),
    logoUrl: cleanUrl_(input.logoUrl),
    sourceUrl: sourceUrl,
    publishStatus: publishStatus,
    priority: priority
  };
  var dedupeHash = sha256Hex_('scholarship\n' + stableStringify_(semantic));

  var sh = scholarshipSheet_();
  var data = sheetRows_(sh);
  var requestedId = clean_(input.id, 80);
  if (requestedId && !validId_(requestedId)) throw new Error('ID trường không hợp lệ.');
  var requestedRow = Number(input.row) || 0;
  var rowIndex = 0;
  var existing = null;
  var takenIds = {};
  var takenSlugs = {};
  for (var r = 1; r < data.values.length; r++) {
    var item = scholarshipFromRow_(data, data.values[r], r + 1);
    if (!item.name && !item.id) continue;
    if (item.id) takenIds[item.id] = r + 1;
    if (item.slug) takenSlugs[item.slug] = item.id;
    if ((requestedId && item.id === requestedId) ||
        (requestedRow > 1 && r + 1 === requestedRow)) {
      if (rowIndex && rowIndex !== r + 1) {
        throw new Error('ID và số dòng không khớp cùng một trường.');
      }
      rowIndex = r + 1;
      existing = item;
    }
  }
  if (existing) {
    if (requestedId && existing.id && requestedId !== existing.id) {
      throw new Error('ID trường là bất biến, không đổi được.');
    }
    if (existing.deletedAt) {
      throw new Error('Trường đã xóa mềm, không sửa trực tiếp được.');
    }
    assertNoConflict_(existing, input);
  } else if (requestedRow > 1) {
    throw new Error('Không tìm thấy dòng trường cần sửa.');
  }

  if (!existing) {
    for (var q = 1; q < data.values.length; q++) {
      var dup = scholarshipFromRow_(data, data.values[q], q + 1);
      if (dup.name && !dup.deletedAt && dup.dedupeHash === dedupeHash) {
        return {
          id: dup.id, slug: dup.slug, entityType: 'scholarship',
          deduplicated: true
        };
      }
    }
  }

  var id = existing && existing.id ? existing.id
    : (requestedId || uniqueSlug_(slug_(name), takenIds));
  if (existing && takenSlugs[existing.slug] === id) delete takenSlugs[existing.slug];
  var slug = existing && existing.slug
    ? existing.slug
    : uniqueSlug_(slug_(input.slug || id || name), takenSlugs);
  var now = nowVn_();
  var fields = {
    'ID (không sửa)': id,
    'Trường': name,
    'Viết tắt': semantic.short,
    'Quốc gia': semantic.country,
    'Thành phố': semantic.city,
    'Học bổng': scholarship,
    'Giá trị %': valuePercent,
    'Bậc học': semantic.level,
    'Kỳ nhập học': semantic.intake,
    'Hạn nộp': deadline,
    'Chi tiết / điều kiện': semantic.details,
    'Ảnh campus (URL/file)': semantic.imageUrl,
    'Logo (URL/file)': semantic.logoUrl,
    'Nguồn xác minh': sourceUrl,
    'Hiển thị': publishStatus === 'PUBLISHED' ? 'TRUE' : 'FALSE',
    'Slug': slug,
    'Trạng thái xuất bản': publishStatus,
    'Ưu tiên': String(priority),
    'Loại hạn nộp': deadlineType,
    'Ngày tạo': existing && existing.createdAt ? existing.createdAt : now,
    'Người tạo': existing && existing.createdBy ? existing.createdBy : email,
    'Ngày cập nhật': now,
    'Người cập nhật': email,
    'Ngày xóa': '',
    'Người xóa': '',
    'Client request ID': clientReqId,
    'Dedupe hash': dedupeHash
  };
  /* Chỉ ghi cột đã biết; cột nội bộ khác của 287 dòng cũ giữ nguyên. */
  writeRowFields_(sh, data, rowIndex, fields);
  audit_(email, existing ? 'scholarship.update' : 'scholarship.create',
    'scholarship', id, clientReqId, dedupeHash, name);
  return { id: id, slug: slug, entityType: 'scholarship' };
}

function deleteScholarship_(input, email, clientReqId) {
  input = input || {};
  var requestedId = clean_(input.id, 80);
  var requestedRow = Number(input.row) || 0;
  if (!requestedId && !requestedRow) throw new Error('Thiếu trường cần xóa.');
  var sh = scholarshipSheet_();
  var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var item = scholarshipFromRow_(data, data.values[r], r + 1);
    if (!((requestedId && item.id === requestedId) ||
          (requestedRow > 1 && r + 1 === requestedRow))) continue;
    if (requestedId && item.id && requestedId !== item.id) {
      throw new Error('ID và số dòng không khớp cùng một trường.');
    }
    if (!item.deletedAt) {
      writeRowFields_(sh, data, r + 1, {
        'Hiển thị': 'FALSE',
        'Trạng thái xuất bản': 'DRAFT',
        'Ngày cập nhật': nowVn_(),
        'Người cập nhật': email,
        'Ngày xóa': nowVn_(),
        'Người xóa': email,
        'Client request ID': clientReqId
      });
      audit_(email, 'scholarship.soft_delete', 'scholarship', item.id,
        clientReqId, item.dedupeHash, item.name);
    }
    return {
      id: item.id, slug: item.slug, entityType: 'scholarship', deleted: true
    };
  }
  throw new Error('Không tìm thấy trường cần xóa.');
}

/* ---------- Images: magic bytes, dimensions, SHA-256 dedupe ---------- */

function imageFromRow_(data, row) {
  return {
    id: rowGet_(data, row, 'id'),
    driveFileId: rowGet_(data, row, 'driveFileId'),
    kind: rowGet_(data, row, 'kind'),
    name: rowGet_(data, row, 'name'),
    url: rowGet_(data, row, 'url'),
    mimeType: rowGet_(data, row, 'mimeType'),
    sizeBytes: Number(rowGet_(data, row, 'sizeBytes')) || 0,
    width: Number(rowGet_(data, row, 'width')) || 0,
    height: Number(rowGet_(data, row, 'height')) || 0,
    alt: rowGet_(data, row, 'alt'),
    sha256: rowGet_(data, row, 'sha256'),
    status: rowGet_(data, row, 'status'),
    createdAt: rowGet_(data, row, 'createdAt'),
    createdBy: rowGet_(data, row, 'createdBy'),
    updatedAt: rowGet_(data, row, 'updatedAt'),
    updatedBy: rowGet_(data, row, 'updatedBy'),
    deletedAt: rowGet_(data, row, 'deletedAt'),
    deletedBy: rowGet_(data, row, 'deletedBy'),
    clientReqId: rowGet_(data, row, 'clientReqId'),
    dedupeHash: rowGet_(data, row, 'dedupeHash')
  };
}
function listImages_() {
  var sh = imagesSheet_();
  var data = sheetRows_(sh);
  var out = [];
  for (var r = 1; r < data.values.length; r++) {
    var image = imageFromRow_(data, data.values[r]);
    if (image.id && !image.deletedAt) out.push(image);
  }
  return out;
}

function unsignedByte_(bytes, i) { return (bytes[i] + 256) % 256; }
function readBe16_(bytes, i) {
  return unsignedByte_(bytes, i) * 256 + unsignedByte_(bytes, i + 1);
}
function readBe32_(bytes, i) {
  return unsignedByte_(bytes, i) * 16777216 +
    unsignedByte_(bytes, i + 1) * 65536 +
    unsignedByte_(bytes, i + 2) * 256 + unsignedByte_(bytes, i + 3);
}
function readLe24_(bytes, i) {
  return unsignedByte_(bytes, i) +
    unsignedByte_(bytes, i + 1) * 256 +
    unsignedByte_(bytes, i + 2) * 65536;
}

function inspectImageBytes_(bytes, declaredMime) {
  if (!bytes || !bytes.length) throw new Error('File ảnh trống.');
  if (bytes.length > ADMIN_MAX_IMAGE_BYTES) {
    throw new Error('Ảnh sau nén phải từ 2MB trở xuống.');
  }
  var mime = '';
  var width = 0;
  var height = 0;

  if (bytes.length >= 24 &&
      unsignedByte_(bytes, 0) === 0x89 && unsignedByte_(bytes, 1) === 0x50 &&
      unsignedByte_(bytes, 2) === 0x4e && unsignedByte_(bytes, 3) === 0x47 &&
      unsignedByte_(bytes, 4) === 0x0d && unsignedByte_(bytes, 5) === 0x0a &&
      unsignedByte_(bytes, 6) === 0x1a && unsignedByte_(bytes, 7) === 0x0a) {
    mime = 'image/png';
    width = readBe32_(bytes, 16);
    height = readBe32_(bytes, 20);
  } else if (bytes.length >= 4 &&
      unsignedByte_(bytes, 0) === 0xff && unsignedByte_(bytes, 1) === 0xd8 &&
      unsignedByte_(bytes, 2) === 0xff) {
    mime = 'image/jpeg';
    var i = 2;
    while (i + 9 < bytes.length) {
      if (unsignedByte_(bytes, i) !== 0xff) break;
      var marker = unsignedByte_(bytes, i + 1);
      if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
      var segmentLength = readBe16_(bytes, i + 2);
      if (segmentLength < 2 || i + 2 + segmentLength > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
           0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].indexOf(marker) >= 0) {
        height = readBe16_(bytes, i + 5);
        width = readBe16_(bytes, i + 7);
        break;
      }
      i += 2 + segmentLength;
    }
  } else if (bytes.length >= 30 &&
      String.fromCharCode(unsignedByte_(bytes, 0), unsignedByte_(bytes, 1),
        unsignedByte_(bytes, 2), unsignedByte_(bytes, 3)) === 'RIFF' &&
      String.fromCharCode(unsignedByte_(bytes, 8), unsignedByte_(bytes, 9),
        unsignedByte_(bytes, 10), unsignedByte_(bytes, 11)) === 'WEBP') {
    mime = 'image/webp';
    var chunk = String.fromCharCode(unsignedByte_(bytes, 12),
      unsignedByte_(bytes, 13), unsignedByte_(bytes, 14),
      unsignedByte_(bytes, 15));
    if (chunk === 'VP8X') {
      width = readLe24_(bytes, 24) + 1;
      height = readLe24_(bytes, 27) + 1;
    } else if (chunk === 'VP8L' && unsignedByte_(bytes, 20) === 0x2f) {
      var bits = unsignedByte_(bytes, 21) +
        unsignedByte_(bytes, 22) * 256 +
        unsignedByte_(bytes, 23) * 65536 +
        unsignedByte_(bytes, 24) * 16777216;
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (chunk === 'VP8 ') {
      width = (unsignedByte_(bytes, 26) +
        (unsignedByte_(bytes, 27) & 0x3f) * 256);
      height = (unsignedByte_(bytes, 28) +
        (unsignedByte_(bytes, 29) & 0x3f) * 256);
    }
  }

  if (!mime) {
    throw new Error('Chỉ nhận ảnh JPEG, PNG hoặc WebP thật; không nhận SVG/HTML.');
  }
  if (declaredMime && declaredMime !== mime) {
    throw new Error('Định dạng ảnh khai báo không khớp nội dung file.');
  }
  if (!width || !height || width > 12000 || height > 12000) {
    throw new Error('Không đọc được kích thước ảnh hoặc ảnh quá lớn.');
  }
  return { mimeType: mime, width: width, height: height, sizeBytes: bytes.length };
}

function imageFolder_() {
  var props = PropertiesService.getScriptProperties();
  var folderId = props.getProperty('SW_IMAGE_FOLDER_ID');
  if (folderId) {
    try { return DriveApp.getFolderById(folderId); } catch (e) {}
  }
  var found = DriveApp.getFoldersByName(ADMIN_IMAGE_FOLDER);
  var folder = found.hasNext() ? found.next() : DriveApp.createFolder(ADMIN_IMAGE_FOLDER);
  props.setProperty('SW_IMAGE_FOLDER_ID', folder.getId());
  return folder;
}

function uploadImage_(payload, email, clientReqId) {
  payload = payload || {};
  var alt = clean_(payload.alt, 180);
  if (alt.length < 3) throw new Error('Hãy nhập mô tả alt cho ảnh.');
  var kind = clean_(payload.kind, 20).toLowerCase();
  if (['event', 'campus', 'logo'].indexOf(kind) < 0) {
    throw new Error('Loại ảnh không hợp lệ.');
  }
  var dataUrl = String(payload.dataUrl || '');
  var match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error('File không phải ảnh JPG/PNG/WebP hợp lệ.');
  var bytes;
  try { bytes = Utilities.base64Decode(match[2]); }
  catch (e) { throw new Error('Dữ liệu ảnh base64 không hợp lệ.'); }
  var info = inspectImageBytes_(bytes, match[1]);
  if (payload.width && Number(payload.width) !== info.width ||
      payload.height && Number(payload.height) !== info.height) {
    throw new Error('Kích thước ảnh client gửi không khớp file thật.');
  }
  if (payload.sizeBytes && Number(payload.sizeBytes) !== info.sizeBytes) {
    throw new Error('Dung lượng ảnh client gửi không khớp file thật.');
  }
  var sha256 = sha256Hex_(bytes);
  var dedupeHash = sha256Hex_('image\n' + kind + '\n' + sha256);

  var sh = imagesSheet_();
  var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var existing = imageFromRow_(data, data.values[r]);
    if (existing.id && !existing.deletedAt &&
        existing.kind === kind && existing.sha256 === sha256) {
      return {
        id: existing.id, name: existing.name, url: existing.url,
        alt: existing.alt, sha256: sha256, entityType: 'image',
        deduplicated: true
      };
    }
  }

  var ext = info.mimeType === 'image/png' ? 'png'
    : (info.mimeType === 'image/webp' ? 'webp' : 'jpg');
  var safeName = slug_(payload.name || alt).slice(0, 60);
  var fileName = kind + '-' + safeName + '-' + sha256.slice(0, 12) + '.' + ext;
  var blob = Utilities.newBlob(bytes, info.mimeType, fileName);
  var file = imageFolder_().createFile(blob);
  /* Chỉ ảnh admin chủ động upload mới public theo link để web hiển thị. */
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  var driveFileId = file.getId();
  var id = 'img-' + kind + '-' + sha256.slice(0, 20);
  var url = 'https://drive.google.com/thumbnail?id=' + driveFileId + '&sz=w1600';
  var now = nowVn_();
  writeRowFields_(sh, data, 0, {
    id: id,
    driveFileId: driveFileId,
    kind: kind,
    name: fileName,
    url: url,
    mimeType: info.mimeType,
    sizeBytes: String(info.sizeBytes),
    width: String(info.width),
    height: String(info.height),
    alt: alt,
    sha256: sha256,
    status: 'PUBLISHED',
    createdAt: now,
    createdBy: email,
    updatedAt: now,
    updatedBy: email,
    deletedAt: '',
    deletedBy: '',
    clientReqId: clientReqId,
    dedupeHash: dedupeHash
  });
  audit_(email, 'image.create', 'image', id, clientReqId, dedupeHash, alt);
  return {
    id: id, name: fileName, url: url, alt: alt, sha256: sha256,
    width: info.width, height: info.height, sizeBytes: info.sizeBytes,
    mimeType: info.mimeType, entityType: 'image'
  };
}

function deleteImage_(input, email, clientReqId) {
  var id = clean_(input && input.id, 100);
  if (!id) throw new Error('Thiếu ID ảnh cần xóa.');
  var sh = imagesSheet_();
  var data = sheetRows_(sh);
  for (var r = 1; r < data.values.length; r++) {
    var image = imageFromRow_(data, data.values[r]);
    if (image.id !== id) continue;
    if (!image.deletedAt) {
      var references = [];
      listEvents_().forEach(function (ev) {
        if (ev.imageUrl === image.url ||
            (image.driveFileId && ev.imageUrl.indexOf(image.driveFileId) >= 0)) {
          references.push('event:' + ev.id);
        }
      });
      listScholarships_().forEach(function (school) {
        [school.imageUrl, school.logoUrl].forEach(function (url) {
          if (url === image.url ||
              (image.driveFileId && url.indexOf(image.driveFileId) >= 0)) {
            references.push('scholarship:' + school.id);
          }
        });
      });
      if (references.length) {
        throw new Error('Ảnh đang được dùng bởi ' + references.join(', ') +
          '. Hãy gỡ khỏi nội dung trước khi xóa.');
      }
      writeRowFields_(sh, data, r + 1, {
        status: 'DELETED',
        updatedAt: nowVn_(),
        updatedBy: email,
        deletedAt: nowVn_(),
        deletedBy: email,
        clientReqId: clientReqId
      });
      try { DriveApp.getFileById(image.driveFileId).setTrashed(true); } catch (e) {}
      audit_(email, 'image.soft_delete', 'image', id, clientReqId,
        image.dedupeHash, image.alt);
    }
    return { id: id, url: image.url, entityType: 'image', deleted: true };
  }
  throw new Error('Không tìm thấy ảnh cần xóa.');
}
