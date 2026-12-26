import type { ModelSelection } from '@/hooks/useModelSelection';
import { supabase } from '@/integrations/supabase/client';

const CHAT_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/chat`;
const PROVIDER_URLS = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
} as const;
const MAX_PAYLOAD_LENGTH = 1024 * 1024 - 1;
const JPEG_DATA_URL_PATTERN = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/i;
const TREOS_JSON_SYSTEM_PROMPT = 'Sen bir JSON üretim motorusun. Kullanıcının verdiği görevi analiz et ve SADECE şu formatta bir JSON nesnesi döndür: {"nodes": [{"id": "1", "label": "Adım", "tool": "simulate_action", "arguments": {}}], "edges": []}. JSON dışında HİÇBİR ŞEY (açıklama, selamlama, markdown işareti) yazma.';

type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string | ChatContentPart[];
}

export interface ChatRequest {
  treGozMode?: boolean;
  treGozImageUrl?: string;
  messages?: unknown;
  [key: string]: unknown;
}

const TRE_GOZ_SYSTEM_PROMPT = `TRE-GÖZ MODÜLÜ (Görsel Analiz):
- Kullanıcının gönderdiği görseli doğrudan analiz et.
- OCR kullanma; görseli doğrudan multimodal olarak değerlendir.
- Görselde belge varsa: türünü belirle, özet çıkar, gerekirse çevir.
- Görselde nesne varsa: nesneyi tanımla, kullanıcının sorusuna göre bilgi ver.
- Emin olamadığın yorumlarda "görüntüden kesin olarak anlaşılamıyor" diye belirt.
- Kullanıcıya her zaman Türkçe ve kısa yanıt ver.`;

function sanitizeText(text: string): string {
  return text
    .replace(/data:[^,\s]*;base64,[A-Za-z0-9+/=\r\n]+/gi, '[görsel kaldırıldı]')
    .replace(/[A-Za-z0-9+/]{1024,}={0,2}/g, '[veri kaldırıldı]');
}

function sanitizePayloadValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeText(value);
  if (Array.isArray(value)) return value.map(sanitizePayloadValue);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]: [string, unknown]) => {
          if (key === 'treGozImageUrl') return true;
          const keyParts = key
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .toLowerCase()
            .split(/[^a-z0-9]+/);
          return !(
            keyParts.some(part => ['file', 'files', 'image', 'images', 'base64', 'binary'].includes(part)) ||
            (keyParts.includes('data') && keyParts.includes('url'))
          );
        })
        .map(([key, nestedValue]: [string, unknown]) => [
          key,
          key === 'treGozImageUrl' && typeof nestedValue === 'string'
            ? nestedValue
            : sanitizePayloadValue(nestedValue),
        ]),
    );
  }
  return value;
}

function getTextMessages(messages: unknown): ChatMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((message): message is { role: unknown; content: unknown } =>
      typeof message === 'object' && message !== null && !Array.isArray(message),
    )
    .filter(
      (message): message is { role: 'user' | 'assistant'; content: string } =>
        (message.role === 'user' || message.role === 'assistant') &&
        typeof message.content === 'string',
    )
    .slice(-10)
    .map(({ role, content }) => ({ role, content: sanitizeText(content) }));
}

function getVisionMessages(messages: ChatMessage[], imageUrl?: string): ChatMessage[] {
  if (!imageUrl) return messages;
  let lastUserIndex = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user') lastUserIndex = index;
  });
  if (lastUserIndex < 0) return messages;
  return messages.map((message, index) => index === lastUserIndex
    ? {
      ...message,
      content: [
        { type: 'text', text: typeof message.content === 'string' ? message.content : '' },
        { type: 'image_url', image_url: { url: imageUrl } },
      ],
    }
    : message);
}

function serializePayload(payload: { messages?: ChatMessage[]; [key: string]: unknown }): string {
  const messages = payload.messages ?? [];
  let serialized = JSON.stringify(payload);
  while (
    serialized.length > MAX_PAYLOAD_LENGTH &&
    messages.filter(message => message.role !== 'system').length > 1
  ) {
    const oldestConversationMessage = messages.findIndex(message => message.role !== 'system');
    messages.splice(oldestConversationMessage, 1);
    serialized = JSON.stringify(payload);
  }

  if (serialized.length > MAX_PAYLOAD_LENGTH) {
    const lastMessage = [...messages].reverse().find(message => message.role !== 'system')
      ?? messages.at(-1);
    if (lastMessage) {
      const textPart = Array.isArray(lastMessage.content)
        ? lastMessage.content.find((part): part is Extract<ChatContentPart, { type: 'text' }> => part.type === 'text')
        : undefined;
      const originalContent = typeof lastMessage.content === 'string' ? lastMessage.content : textPart?.text ?? '';
      let low = 0;
      let high = originalContent.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (typeof lastMessage.content === 'string') {
          lastMessage.content = originalContent.slice(0, mid);
        } else if (textPart) {
          textPart.text = originalContent.slice(0, mid);
        }
        if (JSON.stringify(payload).length <= MAX_PAYLOAD_LENGTH) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      if (typeof lastMessage.content === 'string') {
        lastMessage.content = originalContent.slice(0, low);
      } else if (textPart) {
        textPart.text = originalContent.slice(0, low);
      }
      serialized = JSON.stringify(payload);
    }
  }

  if (serialized.length > MAX_PAYLOAD_LENGTH) {
    throw new Error('Chat request payload exceeds 1 MB after removing attachments and history');
  }
  console.info(`Chat request payload size: ${serialized.length} characters`);
  return serialized;
}

interface ChatRequestOptions {
  modelSelection: ModelSelection;
  body: ChatRequest;
  headers: HeadersInit;
}

export function getTreGozRequestErrorMessage(status: number): string | null {
  if (status === 401) return 'Oturum süren dolmuş olabilir, lütfen tekrar giriş yap';
  if (status === 400) return 'Görsel formatı desteklenmiyor';
  return null;
}

export async function requestChatCompletion({
  modelSelection,
  body,
  headers,
}: ChatRequestOptions): Promise<Response> {
  const isTreGozMode = body.treGozMode === true;
  const treGozImageUrl = isTreGozMode && typeof body.treGozImageUrl === 'string'
    ? body.treGozImageUrl.trim()
    : undefined;
  if (treGozImageUrl) {
    const isJpegDataUrl = JPEG_DATA_URL_PATTERN.test(treGozImageUrl);
    let isHttpsUrl = false;
    try {
      isHttpsUrl = new URL(treGozImageUrl).protocol === 'https:';
    } catch {
      // Data URLs are validated separately from HTTPS URLs.
    }
    if (!isJpegDataUrl && !isHttpsUrl) {
      return new Response(JSON.stringify({ error: 'Görsel formatı desteklenmiyor' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  if (modelSelection.provider === 'tre-gguf') {
    if (treGozImageUrl) {
      return new Response(JSON.stringify({ error: 'Tre GGUF metin sohbetini destekler; görsel analizi için farklı bir motor seçin.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (!window.electronAPI) {
      return new Response(JSON.stringify({ error: 'Tre GGUF yalnızca TreAI masaüstü uygulamasında kullanılabilir.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const status = await window.electronAPI.getLocalEngineStatus();
    if (!status.running || !status.port) {
      return new Response(JSON.stringify({ error: 'Yerel motor çalışmıyor. Tre Mağazası’ndan etkinleştirin.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const sanitizedBody = sanitizePayloadValue(body) as Record<string, unknown>;
    const messages = getTextMessages(body.messages);
    if (!messages.length) {
      return new Response(JSON.stringify({ error: 'Chat messages are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const systemContext = sanitizedBody.treosMode === true
      ? TREOS_JSON_SYSTEM_PROMPT
      : typeof sanitizedBody.systemPrompt === 'string' && sanitizedBody.systemPrompt.trim()
        ? sanitizedBody.systemPrompt.trim()
        : [
          "You are Tre, the user's helpful AI assistant.",
          typeof sanitizedBody.language === 'string' ? `Respond in ${sanitizedBody.language}.` : null,
          typeof sanitizedBody.personality === 'string' ? `Use a ${sanitizedBody.personality} personality.` : null,
          typeof sanitizedBody.customPersonality === 'string' ? sanitizedBody.customPersonality : null,
          typeof sanitizedBody.memoryContext === 'string' ? sanitizedBody.memoryContext : null,
          typeof sanitizedBody.moodContext === 'string' ? sanitizedBody.moodContext : null,
        ].filter((part): part is string => Boolean(part)).join('\n\n');

    try {
      return await fetch(`http://127.0.0.1:${status.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serializePayload({
          model: 'tre-gguf',
          messages: [{ role: 'system', content: systemContext }, ...messages],
          stream: true,
        }),
      });
    } catch {
      return new Response(JSON.stringify({ error: 'Yerel motor başlatılamadı, tekrar deneyin' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  if (modelSelection.provider === 'byok') {
    const apiKey = modelSelection.apiKey.trim();
    if (!apiKey) {
      return new Response(JSON.stringify({ error: 'BYOK API key is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const messages = getTextMessages(body.messages);
    if (!messages.length) {
      return new Response(JSON.stringify({ error: 'Chat messages are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const sanitizedBody = sanitizePayloadValue(body) as Record<string, unknown>;
    const isTreOSMode = sanitizedBody.treosMode === true;
    const plainMessages = isTreOSMode
      ? messages.filter((message) => message.role === 'user').slice(-1)
      : messages;
    if (!plainMessages.length) {
      return new Response(JSON.stringify({ error: 'A TreOS task message is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const systemContext = isTreOSMode
      ? TREOS_JSON_SYSTEM_PROMPT
      : typeof sanitizedBody.systemPrompt === 'string' && sanitizedBody.systemPrompt.trim()
        ? sanitizedBody.systemPrompt.trim()
        : [
        "You are Tre, the user's helpful AI assistant.",
        typeof sanitizedBody.language === 'string' ? `Respond in ${sanitizedBody.language}.` : null,
        typeof sanitizedBody.personality === 'string' ? `Use a ${sanitizedBody.personality} personality.` : null,
        typeof sanitizedBody.customPersonality === 'string' ? sanitizedBody.customPersonality : null,
        typeof sanitizedBody.memoryContext === 'string' ? sanitizedBody.memoryContext : null,
        typeof sanitizedBody.moodContext === 'string' ? sanitizedBody.moodContext : null,
      ].filter((part): part is string => Boolean(part)).join('\n\n');

    const requestMessages = getVisionMessages(plainMessages, treGozImageUrl);
    const payload = {
      model: modelSelection.apiProvider === 'groq'
        ? treGozImageUrl
          ? 'meta-llama/llama-4-scout-17b-16e-instruct'
          : 'openai/gpt-oss-120b'
        : treGozImageUrl
          ? 'google/gemini-2.5-flash-lite'
        : sanitizedBody.thinkingMode === 'deep'
          ? 'google/gemini-2.5-pro'
          : 'google/gemini-2.5-flash-lite',
      messages: [
        {
          role: 'system' as const,
          content: isTreGozMode ? `${systemContext}\n\n${TRE_GOZ_SYSTEM_PROMPT}` : systemContext,
        },
        ...requestMessages,
      ],
      stream: true,
    };
    const serializedPayload = serializePayload(payload);

    const response = await fetch(PROVIDER_URLS[modelSelection.apiProvider], {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(modelSelection.apiProvider === 'openrouter' && typeof window !== 'undefined'
          ? { 'HTTP-Referer': window.location.origin, 'X-Title': 'Tre' }
          : {}),
      },
      body: serializedPayload,
    });

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      return new Response(JSON.stringify({ error: 'Anahtar geçersiz', code: 'INVALID_API_KEY' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return response;
  }

  if (modelSelection.provider !== 'default') {
    throw new Error(`Unsupported chat provider: ${modelSelection.provider}`);
  }

  const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!apiKey) throw new Error('Supabase anon key is not configured');

  const supabaseHeaders = new Headers(headers);
  supabaseHeaders.set('apikey', apiKey);
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session?.access_token) {
    return new Response(JSON.stringify({
      error: getTreGozRequestErrorMessage(401),
    }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  supabaseHeaders.set('Authorization', `Bearer ${session.access_token}`);

  const sanitizedBody = sanitizePayloadValue(body) as Record<string, unknown>;
  const messages = getTextMessages(body.messages);
  const isTreOSMode = sanitizedBody.treosMode === true;
  const requestMessages = isTreOSMode
    ? messages.filter((message) => message.role === 'user').slice(-1)
    : messages;
  if (Array.isArray(body.messages) && requestMessages.length === 0) {
    return new Response(JSON.stringify({ error: 'Chat messages are required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const payload = isTreOSMode
    ? {
      treosMode: true,
      treosConnectionMode: sanitizedBody.treosConnectionMode,
      messages: requestMessages,
      provider: 'default',
    }
    : {
      ...sanitizedBody,
      ...(Array.isArray(body.messages) ? { messages: requestMessages } : {}),
      ...(isTreGozMode ? { treGozMode: true, ...(treGozImageUrl ? { treGozImageUrl } : {}) } : {}),
      provider: 'default',
    };
  const serializedPayload = serializePayload(payload);

  return fetch(CHAT_URL, {
    method: 'POST',
    headers: supabaseHeaders,
    body: serializedPayload,
  });
}
