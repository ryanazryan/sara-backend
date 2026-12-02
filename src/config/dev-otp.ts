/** Local-only synthetic-account OTP. Never enable on a shared/public server. */
export function readDevOtp(env: NodeJS.ProcessEnv): string | undefined {
  const code = env.DEV_STATIC_OTP;
  if (code === undefined || code === "") return undefined;
  if (env.NODE_ENV !== "development") {
    throw new Error("DEV_STATIC_OTP is permitted only in development");
  }
  if (code.length !== 6 || !/^\d{6}$/.test(code)) {
    throw new Error("DEV_STATIC_OTP must contain exactly six digits");
  }
  if (env.DB_NAME !== "sara_dev_otp" ||
      !["127.0.0.1", "localhost"].includes(env.DB_HOST ?? "")) {
    throw new Error("DEV_STATIC_OTP requires the local sara_dev_otp database");
  }
  if (Number(env.TRUST_PROXY_HOPS ?? "0") !== 0) {
    throw new Error("DEV_STATIC_OTP requires TRUST_PROXY_HOPS=0");
  }
  return code;
}

export function devOtpForEmail(email: string, env: NodeJS.ProcessEnv): string | undefined {
  const code = readDevOtp(env);
  // Only reserved synthetic addresses, never real email accounts.
  return /^[a-z0-9][a-z0-9._-]*@sara\.test$/.test(email) ? code : undefined;
}
