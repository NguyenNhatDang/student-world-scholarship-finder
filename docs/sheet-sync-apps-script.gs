/**
 * Student World Vietnam — Đồng bộ Sheet private -> web công khai.
 *
 * Sheet không public. Script chạy bằng tài khoản Đăng, chỉ xuất:
 * - Học bổng Hiển thị=TRUE, trạng thái trống/PUBLISHED, chưa xóa mềm.
 * - Sự kiện PUBLISHED (hoặc legacy visible=TRUE), chưa xóa mềm, có banner.
 * Dòng DRAFT/FALSE/deleted/ghi chú nội bộ không rời khỏi Sheet.
 * Cache 5 phút cho cả học bổng và sự kiện; client giữ bản tốt gần nhất
 * làm fallback khi endpoint lỗi.
 */
var SYNC_SPREADSHEET_ID = '1qJ33KcQARzttUwHEpGGonYLaW7U15on5rqLiaZcZaag';
var SYNC_SHEET_NAME = 'Học bổng';
var SYNC_EVENTS_SHEET = '_Events';
var SYNC_CACHE_SECONDS = 300;
var SYNC_SCHOLARSHIPS_CACHE_KEY = 'sw-scholarships-v2';
var SYNC_EVENTS_CACHE_KEY = 'sw-events-v2';
var SYNC_TIME_ZONE = 'Asia/Ho_Chi_Minh';

function doGet(e) {
  var type = e && e.parameter ? String(e.parameter.type || '') : '';
  var cache = CacheService.getScriptCache();
  var key = type === 'events' ? SYNC_EVENTS_CACHE_KEY : SYNC_SCHOLARSHIPS_CACHE_KEY;
  var cached = syncCacheGet_(cache, key);
  if (cached) return syncJson_(cached);
  var payload = JSON.stringify(type === 'events' ? buildEvents_() : buildScholarships_());
  syncCachePut_(cache, key, payload);
  return syncJson_(payload);
}

/* CacheService giới hạn ~100KB/key: chia payload thành mảnh 80KB. */
function syncCacheGet_(cache, key) {
  try {
    var meta = cache.get(key + ':meta');
    if (!meta) return null;
    var count = Number(meta);
    if (!count || count > 50) return null;
    var parts = [];
    for (var i = 0; i < count; i++) {
      var part = cache.get(key + ':' + i);
      if (part == null) return null;
      parts.push(part);
    }
    return parts.join('');
  } catch (err) { return null; }
}
function syncCachePut_(cache, key, payload) {
  try {
    var size = 80000;
    var count = Math.ceil(payload.length / size);
    if (count > 50) return;
    for (var i = 0; i < count; i++) {
      cache.put(key + ':' + i, payload.slice(i * size, (i + 1) * size),
        SYNC_CACHE_SECONDS);
    }
    cache.put(key + ':meta', String(count), SYNC_CACHE_SECONDS);
  } catch (err) {}
}

function syncUnsafeCell_(value) {
  var s = String(value == null ? '' : value);
  return /^'[\s\t\r\n]*[=+\-@]/.test(s) ? s.slice(1) : s;
}
function syncSheetData_(sheet) {
  var values = sheet.getDataRange().getValues();
  var headers = (values[0] || []).map(function (h) {
    return String(h || '').trim();
  });
  var col = {};
  headers.forEach(function (h, i) { if (h && col[h] === undefined) col[h] = i; });
  return { values: values, headers: headers, col: col };
}
function syncGet_(data, row, header) {
  var i = data.col[header];
  if (i === undefined) return '';
  var value = row[i];
  if (value instanceof Date) {
    return Utilities.formatDate(value, SYNC_TIME_ZONE,
      "yyyy-MM-dd'T'HH:mm:ss'+07:00'");
  }
  return syncUnsafeCell_(value).trim();
}
function syncAsset_(value) {
  var s = String(value || '').trim();
  if (/^assets\/[A-Za-z0-9._\/-]+$/.test(s)) return s;
  return syncHttps_(s);
}
function syncHttps_(value) {
  var s = String(value || '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : '';
}
function syncJson_(text) {
  return ContentService.createTextOutput(text)
    .setMimeType(ContentService.MimeType.JSON);
}

/** Datetime không offset được hiểu là Asia/Ho_Chi_Minh. */
function syncParseVnDateTime_(value) {
  var s = String(value || '').trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return NaN;
  var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  var hh = Number(m[4]), mi = Number(m[5]), ss = Number(m[6] || 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mi > 59 || ss > 59) {
    return NaN;
  }
  var utc = Date.UTC(y, mo - 1, d, hh, mi, ss);
  var check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 ||
      check.getUTCDate() !== d) return NaN;
  var offsetMinutes = 7 * 60;
  if (m[7] === 'Z') offsetMinutes = 0;
  else if (m[7]) {
    var sign = m[7].charAt(0) === '-' ? -1 : 1;
    var digits = m[7].slice(1).replace(':', '');
    offsetMinutes = sign *
      (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  }
  return utc - offsetMinutes * 60000;
}
function syncFormatVnIso_(ms) {
  return Utilities.formatDate(new Date(ms), SYNC_TIME_ZONE,
    "yyyy-MM-dd'T'HH:mm:ss'+07:00'");
}

function buildEvents_() {
  var out = {
    ok: true,
    updatedAt: Utilities.formatDate(new Date(), SYNC_TIME_ZONE,
      'yyyy-MM-dd HH:mm:ss'),
    count: 0,
    events: []
  };
  var sh = SpreadsheetApp.openById(SYNC_SPREADSHEET_ID)
    .getSheetByName(SYNC_EVENTS_SHEET);
  if (!sh) return out;
  var data = syncSheetData_(sh);
  var now = Date.now();

  for (var r = 1; r < data.values.length; r++) {
    var row = data.values[r];
    if (syncGet_(data, row, 'deletedAt')) continue;
    var publishStatus = syncGet_(data, row, 'publishStatus').toUpperCase();
    if (!publishStatus) {
      publishStatus = syncGet_(data, row, 'visible').toUpperCase() === 'FALSE'
        ? 'DRAFT' : 'PUBLISHED';
    }
    if (publishStatus !== 'PUBLISHED') continue;

    var title = syncGet_(data, row, 'title');
    var startMs = syncParseVnDateTime_(syncGet_(data, row, 'startAt'));
    var endRaw = syncGet_(data, row, 'endAt');
    var endMs = endRaw ? syncParseVnDateTime_(endRaw) : NaN;
    var imageUrl = syncAsset_(syncGet_(data, row, 'imageUrl'));
    if (!title || isNaN(startMs) || !imageUrl) continue;
    if (endRaw && (isNaN(endMs) || endMs <= startMs)) continue;

    /* Legacy chưa có endAt: dùng startAt để suy trạng thái, không bịa giờ kết thúc. */
    var statusAt = isNaN(endMs) ? startMs : endMs;
    out.events.push({
      id: syncGet_(data, row, 'id'),
      slug: syncGet_(data, row, 'slug') || syncGet_(data, row, 'id'),
      title: title,
      status: statusAt < now ? 'past' : 'upcoming',
      publishStatus: 'PUBLISHED',
      startAt: syncFormatVnIso_(startMs),
      endAt: isNaN(endMs) ? '' : syncFormatVnIso_(endMs),
      location: syncGet_(data, row, 'location'),
      imageUrl: imageUrl,
      imageAlt: syncGet_(data, row, 'bannerAlt') || title,
      description: syncGet_(data, row, 'description'),
      registerUrl: syncHttps_(syncGet_(data, row, 'registerUrl'))
    });
  }
  out.events.sort(function (a, b) {
    return String(a.startAt).localeCompare(String(b.startAt));
  });
  out.count = out.events.length;
  return out;
}

function syncDeadlineType_(deadline, explicit) {
  var type = String(explicit || '').trim().toUpperCase();
  if (['FIXED', 'ROLLING', 'UNKNOWN'].indexOf(type) >= 0) return type;
  var text = String(deadline || '').trim().toLowerCase();
  if (/rolling|quanh năm|liên tục|không có hạn|no deadline/.test(text)) {
    return 'ROLLING';
  }
  return text ? 'FIXED' : 'UNKNOWN';
}

function buildScholarships_() {
  var sh = SpreadsheetApp.openById(SYNC_SPREADSHEET_ID)
    .getSheetByName(SYNC_SHEET_NAME);
  if (!sh) throw new Error('Missing sheet');
  var data = syncSheetData_(sh);
  var rows = [];

  for (var r = 1; r < data.values.length; r++) {
    var row = data.values[r];
    if (syncGet_(data, row, 'Hiển thị').toUpperCase() !== 'TRUE') continue;
    var publishStatus = syncGet_(data, row, 'Trạng thái xuất bản').toUpperCase();
    if (publishStatus && publishStatus !== 'PUBLISHED') continue;
    if (syncGet_(data, row, 'Ngày xóa')) continue;

    var name = syncGet_(data, row, 'Trường');
    var scholarship = syncGet_(data, row, 'Học bổng');
    if (!name || !scholarship) continue;
    var deadline = syncGet_(data, row, 'Hạn nộp');
    var priority = Number(syncGet_(data, row, 'Ưu tiên'));
    rows.push({
      _order: r,
      id: syncGet_(data, row, 'ID (không sửa)'),
      slug: syncGet_(data, row, 'Slug') ||
        syncGet_(data, row, 'ID (không sửa)'),
      name: name,
      short: syncGet_(data, row, 'Viết tắt'),
      country: syncGet_(data, row, 'Quốc gia'),
      city: syncGet_(data, row, 'Thành phố'),
      scholarship: scholarship,
      valuePercent: syncGet_(data, row, 'Giá trị %'),
      level: syncGet_(data, row, 'Bậc học'),
      intake: syncGet_(data, row, 'Kỳ nhập học'),
      details: syncGet_(data, row, 'Chi tiết / điều kiện'),
      imageUrl: syncAsset_(syncGet_(data, row, 'Ảnh campus (URL/file)')),
      logoUrl: syncAsset_(syncGet_(data, row, 'Logo (URL/file)')),
      deadline: deadline,
      deadlineType: syncDeadlineType_(deadline,
        syncGet_(data, row, 'Loại hạn nộp')),
      priority: isNaN(priority) ? 0 : priority,
      publishStatus: 'PUBLISHED',
      sourceUrl: syncHttps_(syncGet_(data, row, 'Nguồn xác minh'))
    });
  }

  rows.sort(function (a, b) {
    return (b.priority - a.priority) || (a._order - b._order);
  });
  rows.forEach(function (row) { delete row._order; });
  return {
    ok: true,
    updatedAt: Utilities.formatDate(new Date(), SYNC_TIME_ZONE,
      'yyyy-MM-dd HH:mm:ss'),
    count: rows.length,
    scholarships: rows
  };
}
