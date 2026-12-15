import { renderOtpEmail } from "./otp-email-template.service.js";
import { otpEmailAttachments } from "./otp-email-assets.service.js";
import { Resend } from "resend";

async function sendOtpEmail(to: string, code: string, purpose: "VERIFY_EMAIL" | "RESET_PASSWORD"): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const sender = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !sender) throw new Error("Resend sender/API key is not configured");

  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send({
    from: sender,
    to,
    subject: purpose === "VERIFY_EMAIL" ? "Verifikasi email SARA" : "Reset password SARA",
    html: renderOtpEmail(code,purpose),
    attachments: otpEmailAttachments(),
    text: purpose === "VERIFY_EMAIL"
      ? `Kode verifikasi SARA Anda: ${code}\nKode berlaku 5 menit. Jangan bagikan kode ini.\nAbaikan jika Anda tidak membuat akun SARA.`
      : `Kode reset password SARA Anda: ${code}\nKode berlaku 5 menit. Jangan bagikan kode ini.\nAbaikan jika Anda tidak meminta reset password.`,
  });
  if (error) throw new Error("Resend rejected OTP email");
}

export async function sendVerificationCode(to: string, code: string): Promise<void> {
  await sendOtpEmail(to, code, "VERIFY_EMAIL");
}
export async function sendPasswordResetCode(to: string, code: string): Promise<void> {
  await sendOtpEmail(to, code, "RESET_PASSWORD");
}
