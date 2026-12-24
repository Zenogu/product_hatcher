// 設定、Claude 金鑰與測試帳號。金鑰、帳號與密碼只進不出。
import type { CreateCredentialRequest, Credential, CredentialList, SetApiKeyRequest, Settings } from "../../shared/generated/api.schema.d.ts";
import type { Routes } from "../app.ts";
import { isBrowserReady } from "../browser/index.ts";
import { ApiError } from "../errors.ts";

const api = (name: string) => ({ $ref: `api.schema.json#/$defs/${name}` });

export const settingsRoutes: Routes = async (app, { config, secrets, model }) => {
  const settings = async (): Promise<Settings> => {
    const apiKeySource = await secrets.apiKeySource();
    return { apiKeyConfigured: apiKeySource !== null, apiKeySource, modelId: config.modelId, modelVerification: "candidate", browserReady: isBrowserReady() };
  };

  app.get("/settings", { schema: { response: { 200: api("settings") } } }, settings);

  // 先向 Claude 確認可用才儲存；失敗時原本的金鑰不變。
  app.put<{ Body: SetApiKeyRequest }>("/settings/api-key", { schema: { body: api("setApiKeyRequest"), response: { 200: api("settings") } } }, async (request) => {
    const apiKey = request.body.apiKey.trim();
    await model.verifyApiKey(apiKey);
    await secrets.saveApiKey(apiKey);
    return settings();
  });

  app.delete("/settings/api-key", { schema: { response: { 200: api("settings") } } }, async () => {
    await secrets.deleteApiKey();
    return settings();
  });

  app.get("/credentials", { schema: { response: { 200: api("credentialList") } } }, async (): Promise<CredentialList> => ({ items: await secrets.listCredentials() }));

  app.post<{ Body: CreateCredentialRequest }>("/credentials", { schema: { body: api("createCredentialRequest"), response: { 201: api("credential") } } }, async (request, reply) => {
    const { label, username, password } = request.body;
    const credential: Credential = await secrets.createCredential(label, { username, password });
    return reply.status(201).send(credential);
  });

  app.delete<{ Params: { credentialRef: string } }>("/credentials/:credentialRef", async (request, reply) => {
    if (!await secrets.deleteCredential(request.params.credentialRef)) throw new ApiError("not_found");
    return reply.status(204).send();
  });
};
