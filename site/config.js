// Усе, що стосується конкретного маршруту. Файл спільний для сторінки, Worker і скриптів.
export const LINES = ['473', '477'];
export const TERMINUS = '7228';   // Los Gigantes: тут автобуси розвертаються
export const STATION = '7142';    // Estación Costa Adeje
export const DIRS = {
  // board/alight: зупинки за замовчуванням, поки людина не обере свої
  out:  { board: TERMINUS, alight: STATION, match: /ADEJE|CRISTIANOS|SAN JUAN/i, sampleEvery: 3 },
  home: { board: STATION, alight: TERMINUS, match: /GIGANTES/i, sampleEvery: 3 },
};
export const GTFS_URL = 'https://www.titsa.com/Google_transit.zip';
export const ETA_URL = 'https://www.titsa.com/ajax/xGetInfoParada.php?id_parada=';
export const POLL_MS = 40_000;       // як часто сторінка просить свіжі дані
export const CACHE_MS = 30_000;      // скільки Worker віддає збережену відповідь
export const MAX_STOPS = 40;         // ліміт зупинок на запит (у безкоштовного Worker 50 підзапитів)
export const LOST_MAX_MIN = 10;      // скільки хвилин вести автобус після втрати сигналу
