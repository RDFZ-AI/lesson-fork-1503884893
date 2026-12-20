'use strict';

// 仅供未来服务端在当前平台请求处理函数内调用，不引入浏览器。
async function completeLessonModel(runtimeServices, { messages, maxTokens = 1024, timeoutMs = 30000, signal }) {
  if (!runtimeServices || typeof runtimeServices.chatCompletion !== 'function') {
    throw new Error('platform_model_unavailable');
  }
  const result = await runtimeServices.chatCompletion({ messages, maxTokens, timeoutMs, signal });
  return result.content;
}

module.exports = { completeLessonModel };
