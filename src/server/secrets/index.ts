// 金鑰與測試帳號（DPAPI）、credentialRef 與遮蔽。加密儲存由 T05 加入。

/** 只回答有沒有設定，不回傳金鑰本身。 */
export const hasEnvironmentApiKey = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.ANTHROPIC_API_KEY?.trim());
