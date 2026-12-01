import { readFile, writeFile } from "node:fs/promises";

// Read-only Telegram setup. Never send messages, enable delivery or print the token.
let stage = "read-token-file";
try {
  const token = (
    await readFile("secrets/telegram-bot-token.txt", "utf8")
  ).trim();
  if (!/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/.test(token)) throw new Error();
  const call = async (method: string) => {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/${method}`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    );
    if (!response.ok) throw new Error();
    const body = (await response.json()) as any;
    if (!body.ok) throw new Error();
    return body.result;
  };
  stage = "verify-bot";
  const bot = await call("getMe");
  if (bot.is_bot !== true) throw new Error();
  stage = "find-one-private-start-message";
  // No offset: inspecting updates does not acknowledge or delete them.
  const updates = await call("getUpdates");
  const chats = new Set<string>();
  for (const update of updates) {
    const message = update.message;
    if (message?.chat?.type === "private" && message.text === "/start")
      chats.add(String(message.chat.id));
  }
  if (chats.size !== 1) throw new Error();
  const chatId = [...chats][0];
  if (!/^[1-9]\d{0,19}$/.test(chatId)) throw new Error();
  stage = "save-chat-without-overwriting-existing-destination";
  try {
    await writeFile("secrets/telegram-chat-id.txt", chatId, {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error: any) {
    if (
      error.code !== "EEXIST" ||
      (await readFile("secrets/telegram-chat-id.txt", "utf8")).trim() !== chatId
    )
      throw new Error();
  }
  console.log(
    "Telegram bot verified; one private /start chat saved locally. No message sent, cloud secrets uploaded or alerts enabled. Confirm this bot belongs to you before activation.",
  );
} catch {
  console.error(
    `Telegram setup stopped at ${stage}. Check the local token and send /start privately to a dedicated LOOPI bot. Multiple chats or an existing webhook require manual destination verification. Provider details were not printed.`,
  );
  process.exitCode = 1;
}
