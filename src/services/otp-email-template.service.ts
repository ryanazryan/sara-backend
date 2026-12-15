export function renderOtpEmail(code: string, purpose: "VERIFY_EMAIL" | "RESET_PASSWORD"): string {
  if (code.length !== 6 || !/^\d{6}$/.test(code)) throw Error("Invalid OTP format");
  const verify = purpose === "VERIFY_EMAIL";
  const title = verify ? "Verifikasi email Anda" : "Reset kata sandi Anda";
  const body = verify
    ? "Gunakan kode berikut untuk menyelesaikan pendaftaran akun SARA."
    : "Gunakan kode berikut untuk melanjutkan pengaturan ulang kata sandi SARA.";
  // Inline CID artwork for decoration; OTP and security copy stay live, selectable text.
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${title}</title>
<!--[if !mso]><!-->
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Saira:wght@400..800&amp;display=swap">
<!--<![endif]-->
<!--[if mso]>
<style>
body,table,td,h1,p,span,div,strong {
  font-family:Arial,Helvetica,sans-serif!important;
}
</style>
<![endif]-->
<style>
body,table,td,h1,p,span,div,strong {
  font-family:Saira,Arial,Helvetica,sans-serif;
}

@media only screen and (max-width:480px){
 .outer{padding:10px 6px!important}.inset{padding-left:18px!important;padding-right:18px!important}.header-inset{padding-left:18px!important}.header-logo{width:112px!important}.header-tag{font-size:10px!important;padding-left:0!important}.header-logo-cell{padding-right:9px!important}.header-wave{width:48px!important;height:78px!important}.title{font-size:25px!important}.body-copy{font-size:14px!important}.otp-code{font-size:30px!important;letter-spacing:6px!important}.security-text{font-size:12px!important;padding-left:10px!important}.security-icon{width:46px!important}.footer-logo{width:87px!important}.footer-copy{font-size:10px!important}.footer-leaf{width:38px!important;height:auto!important}
}
</style></head>
<body style="margin:0;padding:0;background:#F8FAF7;color:#171717;font-family:Saira,Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F8FAF7"><tr><td class="outer" align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#F8FAF7" style="max-width:600px;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(18,94,77,.07);">
<tr><td class="header-inset" style="padding-left:44px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>
<td class="header-logo-cell" valign="middle" style="padding-right:16px;"><img class="header-logo" src="cid:sara-logo" width="150" alt="SARA" style="display:block;width:150px;max-width:100%;height:auto;border:0;color:#125E4D;font-weight:bold;font-size:22px;"></td>
<td class="header-tag" valign="middle" style="font-size:13px;line-height:1.35;color:#125E4D;font-weight:600;"><span style="display:block;border-left:1px solid #125E4D;padding-left:12px;">Smart Assistant for<br>Responsive Automation</span></td>
<td align="right" valign="top" style="font-size:0;line-height:0;"><img class="header-wave" src="cid:sara-header-wave" width="160" height="94" alt="" style="display:block;width:160px;height:94px;border:0;"></td>
</tr></table></td></tr>
<tr><td align="center" style="padding:0;font-size:0;line-height:0;"><img src="cid:sara-welcome" width="600" alt="" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></td></tr>
<tr><td class="inset" align="center" style="padding:15px 44px 0;"><h1 class="title" style="margin:0 0 10px;font-size:36px;line-height:1.15;color:#10372C;font-weight:700;letter-spacing:-.7px;">${title}</h1><p class="body-copy" style="margin:0 auto;max-width:440px;color:#171717;font-size:18px;line-height:1.45;">${body}</p></td></tr>
<tr><td class="inset" align="center" style="padding:20px 44px 12px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:420px;table-layout:fixed;"><tr>
<td width="15%" valign="middle" style="font-size:0;line-height:0;"><img src="cid:sara-otp-left" width="63" height="66" alt="" style="display:block;width:100%;height:66px;border:0;"></td>
<td class="otp-code" align="center" valign="middle" height="66" bgcolor="#125E4D" style="background:#125E4D;background-image:linear-gradient(90deg,#125E4D 0%,#105543 50%,#125E4D 100%);color:#FFFFFF;font-size:42px;font-weight:700;letter-spacing:15px;line-height:1.1;white-space:nowrap;">${code}</td>
<td width="15%" valign="middle" style="font-size:0;line-height:0;"><img src="cid:sara-otp-right" width="63" height="66" alt="" style="display:block;width:100%;height:66px;border:0;"></td>
</tr></table></td></tr>
<tr><td class="inset" align="center" style="padding:0 44px 17px;"><table role="presentation" cellspacing="0" cellpadding="0" border="0" bgcolor="#E6F0E8" style="border-radius:24px;"><tr><td valign="middle" style="padding:6px 7px 6px 15px;"><img src="cid:sara-clock" width="22" height="22" alt="" style="display:block;border:0;"></td><td valign="middle" style="padding:6px 15px 6px 0;color:#171717;font-size:14px;line-height:1.35;">Kode berlaku selama <strong style="color:#125E4D;">5 menit.</strong></td></tr></table></td></tr>
<tr><td class="inset" style="padding:0 44px 11px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#E6F0E8" style="border-radius:12px;"><tr><td class="security-icon" width="66" valign="middle" align="center" style="padding:12px 0;"><img src="cid:sara-shield" width="38" height="38" alt="" style="display:block;border:0;"></td><td valign="middle" style="padding:12px 14px 12px 0;"><div class="security-text" style="border-left:1px solid #125E4D;padding-left:16px;font-size:13px;line-height:1.45;color:#171717;"><strong style="font-size:15px;color:#125E4D;">Jaga keamanan akun Anda.</strong><br>Jangan bagikan kode ini kepada siapa pun. Pihak SARA tidak pernah meminta kode verifikasi melalui telepon, chat, atau media lainnya.</div></td></tr></table></td></tr>
<tr><td class="inset" align="center" style="padding:0 44px 15px;color:#171717;font-size:12px;line-height:1.5;">Jika Anda tidak meminta kode ini, abaikan email ini.</td></tr>
<tr><td class="inset" style="padding:0 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td height="1" bgcolor="#E6F0E8" style="font-size:0;line-height:0;">&nbsp;</td></tr></table></td></tr>
<tr><td class="header-inset" style="padding:12px 0 0 44px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td valign="middle" style="padding-right:14px;"><img class="footer-logo" src="cid:sara-logo" width="100" alt="SARA" style="display:block;width:100px;max-width:100%;height:auto;border:0;color:#125E4D;font-weight:bold;"></td><td class="footer-copy" valign="middle" style="font-size:11px;line-height:1.45;color:#171717;"><div style="border-left:1px solid #125E4D;padding-left:12px;">Smart Assistant for Responsive Automation<br>Pesan otomatis SARA. Tidak perlu membalas email ini.</div></td><td align="right" valign="bottom" style="font-size:0;line-height:0;"><img class="footer-leaf" src="cid:sara-footer-leaf" width="55" height="64" alt="" style="display:block;width:55px;height:64px;border:0;"></td></tr></table></td></tr>
<tr><td style="font-size:0;line-height:0;"><img src="cid:sara-footer-wave" width="600" alt="" style="display:block;width:100%;max-width:600px;height:auto;border:0;"></td></tr>
</table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
