/**
 * Endpoint nhận đánh giá tại chỗ từ GitHub Pages -> tab _Reviews.
 * Deploy: Apps Script (tài khoản Đăng) > Deploy > Web app > Execute as: Me,
 * Who has access: Anyone. Dán URL /exec vào REVIEWS_ENDPOINT trong index.html.
 * Đăng duyệt: đổi cột status "Chờ duyệt" -> "approved", rồi xuất các dòng approved
 * sang data/reviews.json trên GitHub (name, stars, text, date, status:"approved").
 */
const REVIEWS_SHEET_ID = 'REPLACE_WITH_CONTENT_PLAN_2027_SHEET_ID';

function doPost(e) {
  try {
    const d = (e && e.parameter) || {};
    if (d.website) return json_({ ok: true }); // honeypot chống spam
    const stars = Number(d.stars);
    const name = String(d.name || 'Học sinh / Phụ huynh').trim().slice(0, 60);
    const text = String(d.text || '').trim().slice(0, 500);
    if (!(stars >= 1 && stars <= 5) || text.length < 5) return json_({ ok: false, error: 'invalid' });
    const lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      const ss = SpreadsheetApp.openById(REVIEWS_SHEET_ID);
      let sheet = ss.getSheetByName('_Reviews');
      if (!sheet) {
        sheet = ss.insertSheet('_Reviews');
        sheet.appendRow(['createdAt', 'name', 'stars', 'text', 'status', 'source']);
      }
      const now = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
      sheet.appendRow([now, name, stars, text, 'Chờ duyệt', String(d.source || '').slice(0, 300)]);
    } finally { lock.releaseLock(); }
    return json_({ ok: true });
  } catch (err) { return json_({ ok: false, error: String(err) }); }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
