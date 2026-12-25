const OpenAI = require("openai");

let client;

function getClient() {
  if (!process.env.OPENAI_API_KEY?.trim()) {
    throw new Error("OpenAI API key is not configured");
  }
  client ||= new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  return client;
}

module.exports = {
  get chat() { return getClient().chat; },
  get responses() { return getClient().responses; },
};
