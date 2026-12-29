/**
 * Mẫu endpoint nhận lead từ GitHub Pages.
 * Chỉ deploy sau khi Đăng duyệt. Không deploy thay bản live chính thức khi chưa được duyệt riêng.
 * Yêu cầu: ghi numeric id, false booleans, giờ Việt Nam; validate; chống spam cơ bản.
 */
const LEADS_SHEET_ID = 'REPLACE_WITH_CONTENT_PLAN_2027_SHEET_ID';
const TEAM_EMAILS = ['hochiminh@studentworld.com.au'];

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents || '{}');
    const name = String(data.name || '').trim();
    const phone = String(data.phone || '').trim();
    if (!name || !/^[0-9+\s]{9,15}$/.test(phone)) return json_({ ok: false, error: 'invalid' });
    if (data.website) return json_({ ok: true }); // honeypot

    const ss = SpreadsheetApp.openById(LEADS_SHEET_ID);
    const sheet = ss.getSheetByName('_Leads');
    const now = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyy-MM-dd HH:mm:ss');
    const lastRow = sheet.getLastRow();
    const ids = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat().map(Number).filter(isFinite) : [];
    const id = (ids.length ? Math.max.apply(null, ids) : 0) + 1;

    // _Leads: id,name,phone,email,source,major,intake,owner,status,nextFollowUp,lastContact,
    // gpaHighSchool,gpaUniversity,financeOverOneBillion,contactable,intakeWithin6To12Months,
    // documentsReady,note,createdAt,updatedAt,updatedBy
    sheet.appendRow([
      id, name, phone, String(data.email || ''), String(data.source || 'Web public'),
      String(data.scholarship || ''), 'Kỳ giữa năm 2027', '', 'Mới', '', '',
      '', '', false, false, false, false,
      [data.country, data.level, data.note].filter(Boolean).join(' | '),
      now, now, 'github-pages'
    ]);

    MailApp.sendEmail(TEAM_EMAILS.join(','), 'Lead học bổng mới: ' + name,
      'Tên: ' + name + '\nSĐT: ' + phone + '\nHọc bổng: ' + (data.scholarship || '') + '\nNguồn: ' + (data.source || ''));
    return json_({ ok: true, id: id });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
