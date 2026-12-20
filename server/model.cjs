'use strict';

// 仅供未来服务端请求处理层调用，不得引入浏览器入口。
async function completeLessonModel(runtimeServices, { messages, maxTokens = 1024, timeoutMs = 30000, signal } = {}) {
  if (!runtimeServices || typeof runtimeServices.chatCompletion !== 'function') {
    throw new Error('当前请求未提供平台模型服务');
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new TypeError('messages 必须为非空数组');
  }
  const result = await runtimeServices.chatCompletion({ messages, maxTokens, timeoutMs, signal });
  return result.content;
}

module.exports = { completeLessonModel };
