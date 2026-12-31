const gplayModule = require('google-play-scraper');
const gplay = gplayModule.default || gplayModule;
const fs = require('fs-extra');
const path = require('path');
const axios = require('axios');

// ID nhà phát triển trên Google Play (tự động đồng bộ toàn bộ app đang có trên store)
const DEVELOPER_ID = '6205244028782286901';

// Các quốc gia kiểm tra khi quét danh sách app từ trang Developer
// (quét cả 'us' và 'vn' để không bỏ sót app chỉ phát hành tại VN hoặc toàn cầu)
const SYNC_COUNTRIES = [
  { lang: 'en', country: 'us' },
  { lang: 'vi', country: 'vn' },
];

// Danh sách các App ID muốn ẩn khỏi website (nếu có)
const EXCLUDED_APP_IDS = [];

// Danh sách các Ứng dụng nổi bật (Featured Apps)
// Nếu app trong danh sách này bị xóa khỏi Play Store, script sẽ tự động bỏ qua
const FEATURED_APP_IDS = [
  'vn.lecon.system.fastchargechecker',
  'com.appbridgevietnam.expiryreminder',
];

// Danh sách ngôn ngữ muốn lấy dữ liệu
const LANGUAGES = [
  'en', 'af', 'id', 'ms', 'cs', 'da', 'de', 'es', 'fil', 'fr',
  'hr', 'it', 'sw', 'hu', 'nl', 'nb', 'uz', 'pl', 'pt', 'ro',
  'sk', 'fi', 'sv', 'vi', 'tr', 'el', 'bg', 'be', 'ky', 'kk',
  'ru', 'sr', 'uk', 'iw', 'ar', 'fa', 'ur', 'am', 'mr', 'ne',
  'hi', 'bn', 'ta', 'te', 'si', 'th', 'lo', 'my', 'km', 'ko',
  'ja', 'zh-CN', 'zh-TW', 'zh-HK'
];

// Bản đồ ánh xạ ngôn ngữ sang quốc gia để lấy đúng rating/dữ liệu của từng vùng
const LANG_TO_COUNTRY = {
  'vi': 'vn', 'ja': 'jp', 'ko': 'kr', 'zh-CN': 'cn', 'zh-TW': 'tw', 'zh-HK': 'hk',
  'ru': 'ru', 'sr': 'rs', 'uk': 'ua', 'iw': 'il', 'ar': 'ae', 'fa': 'ir',
  'ur': 'pk', 'am': 'et', 'mr': 'in', 'ne': 'np', 'hi': 'in', 'bn': 'bd',
  'ta': 'in', 'te': 'in', 'si': 'lk', 'th': 'th', 'lo': 'la', 'my': 'mm',
  'km': 'kh', 'en': 'us', 'af': 'za', 'id': 'id', 'ms': 'my', 'cs': 'cz',
  'da': 'dk', 'de': 'de', 'es': 'es', 'fil': 'ph', 'fr': 'fr', 'hr': 'hr',
  'it': 'it', 'sw': 'ke', 'hu': 'hu', 'nl': 'nl', 'nb': 'no', 'uz': 'uz',
  'pl': 'pl', 'pt': 'pt', 'ro': 'ro', 'sk': 'sk', 'fi': 'fi', 'sv': 'se',
  'tr': 'tr', 'el': 'gr', 'bg': 'bg', 'be': 'by', 'ky': 'kg', 'kk': 'kz'
};

// Cấu hình đường dẫn thư mục
const PROJECT_ROOT = path.join(__dirname, '..');
const ICONS_DIR = path.join(PROJECT_ROOT, 'images', 'icons');
const JS_OUTPUT = path.join(PROJECT_ROOT, 'js', 'apps-data.js');

// Cấu hình tải đồng thời, tự động thử lại và giới hạn thời gian
const TOTAL_TIMEOUT_MS = 60 * 1000; // Tối đa 1 phút, quá thời gian này sẽ dừng và báo lỗi
const REQUEST_TIMEOUT_MS = 15 * 1000; // Timeout cho mỗi request đơn lẻ
const MAX_CONCURRENT_REQUESTS = 80; // Giới hạn số request song song toàn cục để vừa nhanh vừa tránh bị Google chặn 429
const RETRY_DELAY_MS = 1500; // Thời gian chờ trước khi thử lại

// Hàm tạm dừng (có kiểm tra mốc deadline để không chờ vượt quá timeout tổng)
const delay = (ms, deadline) => {
  const remaining = deadline ? Math.max(0, deadline - Date.now()) : ms;
  const waitMs = Math.min(ms, remaining);
  if (waitMs <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, waitMs));
};

// Bọc 1 promise với timeout riêng (tự clear timer khi xong)
function withTimeout(promise, ms, errorMessage) {
  if (ms <= 0) {
    return Promise.reject(new Error(errorMessage));
  }
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorMessage)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

// Bộ giới hạn số request chạy song song cùng lúc trên toàn bộ các app
function createLimiter(maxConcurrent) {
  let activeCount = 0;
  const queue = [];

  const next = () => {
    if (activeCount >= maxConcurrent || queue.length === 0) return;
    activeCount++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        activeCount--;
        next();
      });
  };

  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    next();
  });
}

// Hàm tải icon về thư mục cục bộ (tải hoàn chỉnh vào RAM rồi mới ghi file để tránh hỏng file cũ)
async function downloadIcon(imageUrl, filename, deadline) {
  const filePath = path.join(ICONS_DIR, filename);
  const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, Math.max(1000, deadline - Date.now()));

  const response = await axios({
    url: imageUrl,
    method: 'GET',
    responseType: 'arraybuffer',
    timeout: timeoutMs,
  });

  await fs.writeFile(filePath, Buffer.from(response.data));
}

// Đọc danh sách App ID hiện có trong js/apps-data.js (để so sánh thêm/xóa)
async function getPreviousAppIds() {
  try {
    if (!(await fs.pathExists(JS_OUTPUT))) return [];
    const content = await fs.readFile(JS_OUTPUT, 'utf-8');
    const match = content.match(/const\s+APPS_DATA\s*=\s*(\[[\s\S]*?\]);\s*\n\s*const\s+FEATURED_APPS_DATA/);
    if (!match) return [];
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) ? parsed.map(a => a.id).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Tự động quét toàn bộ danh sách App ID từ trang Developer trên Google Play (quét đồng thời các quốc gia)
async function fetchDeveloperAppIds(deadline) {
  const fetchCountry = async ({ lang, country }) => {
    let attempt = 0;
    while (Date.now() < deadline) {
      attempt++;
      try {
        const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());
        const apps = await withTimeout(
          gplay.developer({
            devId: DEVELOPER_ID,
            num: 100,
            lang,
            country,
          }),
          timeoutMs,
          `Quá thời gian quét danh sách app (${country.toUpperCase()})`
        );
        return apps;
      } catch (err) {
        if (Date.now() >= deadline) {
          throw new Error(`Hết thời gian khi quét danh sách app (${country.toUpperCase()}): ${err.message}`);
        }
        console.log(`  [!] Lỗi lấy danh sách app (${country.toUpperCase()}) lần ${attempt}: ${err.message}. Tự động thử lại...`);
        await delay(RETRY_DELAY_MS, deadline);
      }
    }
    throw new Error(`Quá thời gian 1 phút khi quét danh sách app (${country.toUpperCase()}).`);
  };

  const results = await Promise.all(SYNC_COUNTRIES.map(fetchCountry));
  const appIdSet = new Set();
  for (const apps of results) {
    for (const app of apps) {
      if (app.appId && !EXCLUDED_APP_IDS.includes(app.appId)) {
        appIdSet.add(app.appId);
      }
    }
  }

  return Array.from(appIdSet);
}

// Tải toàn bộ dữ liệu đa ngôn ngữ (+ icon nếu cần) cho 1 app, tự động tải lại phần lỗi cho tới khi xong hoặc hết 1 phút
async function processApp(appId, { dataOnly, skipImages, deadline, limiter, pendingApps }) {
  const appDataItem = {
    id: appId,
    iconLocal: `images/icons/${appId}.png`,
    locales: {}
  };

  let iconUrl = null;
  let remainingLangs = [...LANGUAGES];
  let round = 0;

  while (remainingLangs.length > 0) {
    if (Date.now() >= deadline) {
      throw new Error(`[${appId}] Quá thời gian 1 phút (còn thiếu ${remainingLangs.length}/${LANGUAGES.length} ngôn ngữ).`);
    }

    round++;
    const failedLangs = [];

    await Promise.all(
      remainingLangs.map(lang =>
        limiter(async () => {
          if (Date.now() >= deadline) {
            failedLangs.push(lang);
            return;
          }
          try {
            const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now());
            const appInfo = await withTimeout(
              gplay.app({
                appId,
                lang,
                country: LANG_TO_COUNTRY[lang] || 'us',
              }),
              timeoutMs,
              `Timeout ${appId} (${lang})`
            );
            appDataItem.locales[lang] = appInfo;
            if (!iconUrl && appInfo.icon) {
              iconUrl = appInfo.icon;
            }
          } catch {
            failedLangs.push(lang);
          }
        })
      )
    );

    remainingLangs = failedLangs;

    if (remainingLangs.length > 0) {
      if (Date.now() >= deadline) {
        throw new Error(`[${appId}] Quá thời gian 1 phút (còn thiếu ${remainingLangs.length}/${LANGUAGES.length} ngôn ngữ).`);
      }
      console.log(`  [!] ${appId}: Lỗi ${remainingLangs.length} ngôn ngữ ở lượt ${round} (${remainingLangs.slice(0, 5).join(', ')}${remainingLangs.length > 5 ? '...' : ''}). Tự động tải lại...`);
      await delay(RETRY_DELAY_MS, deadline);
    }
  }

  // Giữ đúng thứ tự key ngôn ngữ theo LANGUAGES cho file JSON gọn gàng
  const orderedLocales = {};
  for (const lang of LANGUAGES) {
    if (appDataItem.locales[lang]) {
      orderedLocales[lang] = appDataItem.locales[lang];
    }
  }
  appDataItem.locales = orderedLocales;

  // Tải icon (có tự động thử lại nếu lỗi)
  const iconFileName = `${appId}.png`;
  const iconFilePath = path.join(ICONS_DIR, iconFileName);
  const needDownloadIcon = !dataOnly && iconUrl && (!skipImages || !(await fs.pathExists(iconFilePath)));

  if (needDownloadIcon) {
    let iconAttempt = 0;
    let iconDownloaded = false;
    while (!iconDownloaded) {
      if (Date.now() >= deadline) {
        throw new Error(`[${appId}] Quá thời gian 1 phút khi tải icon.`);
      }
      iconAttempt++;
      try {
        await limiter(() => downloadIcon(iconUrl, iconFileName, deadline));
        iconDownloaded = true;
      } catch (err) {
        if (Date.now() >= deadline) {
          throw new Error(`[${appId}] Quá thời gian 1 phút khi tải icon: ${err.message}`);
        }
        console.log(`  [!] ${appId}: Lỗi tải icon lần ${iconAttempt} (${err.message}). Tự động tải lại...`);
        await delay(RETRY_DELAY_MS, deadline);
      }
    }
  }

  pendingApps.delete(appId);
  console.log(`  ✓ Hoàn tất ${appId} (${Object.keys(appDataItem.locales).length}/${LANGUAGES.length} ngôn ngữ${needDownloadIcon ? ' + icon' : ''})`);
  return appDataItem;
}

async function buildAppsData() {
  const dataOnly = process.argv.includes('--data-only');
  const skipImages = dataOnly || process.argv.includes('--no-images');
  const startTime = Date.now();
  const deadline = startTime + TOTAL_TIMEOUT_MS;
  const pendingApps = new Set();

  const run = async () => {
    const previousAppIds = await getPreviousAppIds();
    let targetAppIds = [];

    if (dataOnly) {
      console.log('📋 Chế độ --data-only: Sử dụng danh sách ứng dụng hiện có trong js/apps-data.js (không quét lại Play Store, không tải lại icon)...');
      targetAppIds = previousAppIds.filter(id => !EXCLUDED_APP_IDS.includes(id));

      if (targetAppIds.length === 0) {
        throw new Error('Chưa có danh sách ứng dụng trong js/apps-data.js. Vui lòng chạy "npm run update-apps" trước.');
      }

      console.log(`✓ Đang giữ nguyên danh sách ${targetAppIds.length} ứng dụng hiện tại.`);
    } else {
      console.log(`🔍 Đang đồng bộ danh sách ứng dụng từ Google Play (Developer ID: ${DEVELOPER_ID})...`);
      targetAppIds = await fetchDeveloperAppIds(deadline);

      if (targetAppIds.length === 0) {
        throw new Error('Google Play trả về 0 ứng dụng. Đã dừng để tránh xóa nhầm dữ liệu cũ.');
      }

      const addedIds = targetAppIds.filter(id => !previousAppIds.includes(id));
      const removedIds = previousAppIds.filter(id => !targetAppIds.includes(id));

      console.log(`✓ Tìm thấy ${targetAppIds.length} ứng dụng trên Google Play.`);
      if (addedIds.length > 0) {
        console.log(`  ➕ Ứng dụng mới thêm (${addedIds.length}): ${addedIds.join(', ')}`);
      }
      if (removedIds.length > 0) {
        console.log(`  ➖ Ứng dụng đã xóa/ẩn (${removedIds.length}): ${removedIds.join(', ')}`);
      }
      if (previousAppIds.length > 0 && addedIds.length === 0 && removedIds.length === 0) {
        console.log('  = Danh sách ứng dụng không thay đổi.');
      }
    }

    // Đảm bảo thư mục icon và js tồn tại
    await fs.ensureDir(ICONS_DIR);
    await fs.ensureDir(path.dirname(JS_OUTPUT));

    if (skipImages && !dataOnly) {
      console.log('🧹 Chế độ --no-images: Giữ lại icon cũ, chỉ tải icon cho app mới (nếu chưa có) và xóa icon của app đã gỡ...');
    }

    console.log(
      `🚀 Bắt đầu tải ĐỒNG THỜI tất cả ${targetAppIds.length} ứng dụng (${LANGUAGES.length} ngôn ngữ/app${skipImages ? ', bỏ qua ảnh' : ' + icon'}, giới hạn tối đa ${TOTAL_TIMEOUT_MS / 1000}s)...`
    );

    targetAppIds.forEach(id => pendingApps.add(id));
    const limiter = createLimiter(MAX_CONCURRENT_REQUESTS);

    const processedItems = await Promise.all(
      targetAppIds.map(appId =>
        processApp(appId, { dataOnly, skipImages, deadline, limiter, pendingApps })
      )
    );

    const allAppsData = {};
    for (const item of processedItems) {
      if (item && Object.keys(item.locales).length > 0) {
        allAppsData[item.id] = item;
      }
    }

    // Lọc lại dữ liệu theo đúng danh sách mục tiêu
    const appsData = targetAppIds.map(id => allAppsData[id]).filter(Boolean);
    const featuredAppsData = FEATURED_APP_IDS.map(id => allAppsData[id]).filter(Boolean);

    if (appsData.length === 0) {
      throw new Error('Không lấy được dữ liệu chi tiết cho ứng dụng nào. Giữ nguyên dữ liệu cũ.');
    }

    // Chỉ dọn dẹp icon thừa khi chạy đồng bộ danh sách app (không đụng thư mục ảnh khi chạy --data-only)
    if (!dataOnly) {
      const activeIconFiles = new Set(appsData.map(app => `${app.id}.png`));
      const existingIconFiles = await fs.readdir(ICONS_DIR);
      for (const file of existingIconFiles) {
        if (!activeIconFiles.has(file)) {
          await fs.remove(path.join(ICONS_DIR, file));
          console.log(`  🗑 Đã xóa icon thừa: ${file}`);
        }
      }
    }

    // Xuất ra file JavaScript (.js)
    const fileContent = `// File này được sinh tự động bởi lệnh: npm run update-apps\n\nconst APPS_DATA = ${JSON.stringify(appsData, null, 2)};\n\nconst FEATURED_APPS_DATA = ${JSON.stringify(featuredAppsData, null, 2)};\n`;
    await fs.writeFile(JS_OUTPUT, fileContent, 'utf-8');

    const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`\n🎉 Thành công sau ${elapsedSec}s! Đã ${dataOnly ? 'cập nhật dữ liệu cho' : 'đồng bộ'} ${appsData.length} ứng dụng và lưu tại: ${JS_OUTPUT}`);
    console.log(`💡 File JS hiện chứa 2 biến: APPS_DATA (${appsData.length} app) và FEATURED_APPS_DATA (${featuredAppsData.length} app)`);
  };

  try {
    await withTimeout(
      run(),
      TOTAL_TIMEOUT_MS,
      `Quá thời gian tối đa (${TOTAL_TIMEOUT_MS / 1000} giây).${pendingApps.size > 0 ? ` Các app chưa xong: ${Array.from(pendingApps).join(', ')}` : ''} Đã dừng cập nhật và giữ nguyên dữ liệu cũ.`
    );
  } catch (error) {
    console.error(`\n❌ Có lỗi xảy ra trong quá trình build: ${error.message || error}`);
    process.exit(1);
  }
}

buildAppsData();
