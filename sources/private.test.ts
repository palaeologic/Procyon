import { expect, test } from "bun:test";
import { soundsPrivate } from "./private.ts";

test("private names are recognised in every spelling, and words that only contain one are not", () => {
  for (const name of ["password", "passwordHash", "user_passwd", "pwd", "secret", "client_secret", "SECRET_KEY", "apiKey", "api_key", "APIKey", "sshKeys", "token", "accessToken",
    "tokens_left", "authtoken", "session", "sessionId", "email", "contactEmail", "e_mail", "E-Mail", "EmailAddress", "credentials", "licence key"]) expect([name, soundsPrivate(name)]).toEqual([name, true]);
  for (const name of ["secretion", "secretion_level", "secreted_cytokine", "secretedCytokines", "secretory", "salt_mm", "key", "keyboard", "keywords", "tokenizer", "obsession", "passage", "salt", "monkey", "authKeyword"]) expect([name, soundsPrivate(name)]).toEqual([name, false]);
});
