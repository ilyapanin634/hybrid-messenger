import { Buffer } from 'buffer';

// В Hermes нет глобального Buffer, а XMTP SDK обращается к нему при подписи
// (`Client.handleSignatureRequest`). Без этого клиент XMTP не создаётся.
// Отдельный файл, а не строка в index.js: импорты выполняются раньше любого
// кода модуля, и присваивание в index.js случилось бы уже после загрузки App.
const scope = globalThis as unknown as { Buffer?: typeof Buffer };
scope.Buffer = scope.Buffer ?? Buffer;
