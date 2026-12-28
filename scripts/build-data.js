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

// Hàm tải icon về thư mục cục bộ
async function downloadIcon(imageUrl, filename) {
  const filePath = path.join(ICONS_DIR, filename);

  const writer = fs.createWriteStream(filePath);

  const response = await axios({
    url: imageUrl,
    method: 'GET',
    responseType: 'stream'
  });

  response.data.pipe(writer);

  return new Promise((resolve, reject) => {
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
}

// Hàm tạm dừng (tránh bị Google chặn IP)
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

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

// Tự động quét toàn bộ danh sách App ID từ trang Developer trên Google Play
async function fetchDeveloperAppIds() {
  const appIdSet = new Set();
  let anySuccess = false;

  for (const { lang, country } of SYNC_COUNTRIES) {
    let attempt = 0;
    const maxRetries = 3;
    while (attempt < maxRetries) {
      try {
        const apps = await gplay.developer({
          devId: DEVELOPER_ID,
          num: 100,
          lang,
          country,
        });
        anySuccess = true;
        for (const app of apps) {
          if (app.appId && !EXCLUDED_APP_IDS.includes(app.appId)) {
            appIdSet.add(app.appId);
          }
        }
        break;
      } catch (err) {
        attempt++;
        if (attempt >= maxRetries) {
          console.error(`  [X] Không thể lấy danh sách app (${country.toUpperCase()}) sau ${maxRetries} lần thử: ${err.message}`);
        } else {
          console.log(`  [!] Lỗi lấy danh sách app (${country.toUpperCase()}) (Lần ${attempt}/${maxRetries}). Tự động thử lại sau 2s...`);
          await delay(2000);
        }
      }
    }
  }

  if (!anySuccess) {
    throw new Error('Không thể kết nối tới Google Play để đồng bộ danh sách ứng dụng.');
  }

  return Array.from(appIdSet);
}

async function buildAppsData() {
  const dataOnly = process.argv.includes('--data-only');
  const skipImages = dataOnly || process.argv.includes('--no-images');

  try {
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
      targetAppIds = await fetchDeveloperAppIds();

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

    console.log(skipImages
      ? '⏳ Bắt đầu cập nhật dữ liệu đa ngôn ngữ từ Google Play (bỏ qua ảnh)...'
      : '⏳ Bắt đầu lấy dữ liệu đa ngôn ngữ và tải icon từ Google Play...');

    const allAppsData = {};

    for (const appId of targetAppIds) {
      console.log(`\n▶ Đang xử lý: ${appId}`);
      console.log(`  - Đang tải đồng thời ${LANGUAGES.length} ngôn ngữ...`);

      const appDataItem = {
        id: appId,
        iconLocal: `images/icons/${appId}.png`,
        locales: {}
      };

      let iconUrl = null;

      // Hàm fetch cho 1 ngôn ngữ với cơ chế tự động thử lại
      const fetchLangWithRetry = async (lang) => {
        let attempt = 0;
        const maxRetries = 3; // Thử tối đa 3 lần
        while (attempt < maxRetries) {
          try {
            const appInfo = await gplay.app({
              appId,
              lang: lang,
              country: LANG_TO_COUNTRY[lang] || 'us'
            });
            return { lang, success: true, data: appInfo };
          } catch (err) {
            attempt++;
            if (attempt >= maxRetries) {
              console.error(`  [X] Thất bại hoàn toàn cho ${lang.toUpperCase()} sau ${maxRetries} lần thử.`);
              return { lang, success: false, error: err };
            }
            console.log(`  [!] Lỗi lấy ${lang.toUpperCase()} (Lần ${attempt}/${maxRetries}). Tự động thử lại sau 2s...`);
            await delay(2000); // Đợi 2s trước khi thử lại
          }
        }
      };

      // Gửi toàn bộ request của 1 app cùng lúc
      const fetchPromises = LANGUAGES.map(lang => fetchLangWithRetry(lang));
      const results = await Promise.all(fetchPromises);

      // Xử lý kết quả trả về
      for (const res of results) {
        if (res.success && res.data) {
          appDataItem.locales[res.lang] = res.data;
          if (!iconUrl && res.data.icon) {
            iconUrl = res.data.icon;
          }
        }
      }

      // Chỉ thêm vào danh sách nếu lấy thành công ít nhất 1 ngôn ngữ (Tránh lỗi khi app bị xóa khỏi store)
      if (Object.keys(appDataItem.locales).length > 0) {
        const iconFileName = `${appId}.png`;
        const iconFilePath = path.join(ICONS_DIR, iconFileName);

        if (!dataOnly && iconUrl && (!skipImages || !(await fs.pathExists(iconFilePath)))) {
          await downloadIcon(iconUrl, iconFileName);
          console.log(`  ✓ Đã tải icon mới: ${iconFileName}`);
        } else if (skipImages) {
          console.log(`  ✓ Bỏ qua tải icon: ${iconFileName}`);
        }

        allAppsData[appId] = appDataItem;
        console.log(`  ✓ Đã tải xong ${Object.keys(appDataItem.locales).length}/${LANGUAGES.length} ngôn ngữ cho ${appId}`);
      } else {
        console.log(`  [!] Bỏ qua ${appId} vì không tồn tại hoặc lỗi mạng tất cả ngôn ngữ.`);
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

    console.log(`\n🎉 Thành công! Đã ${dataOnly ? 'cập nhật dữ liệu cho' : 'đồng bộ'} ${appsData.length} ứng dụng và lưu tại: ${JS_OUTPUT}`);
    console.log(`💡 File JS hiện chứa 2 biến: APPS_DATA (${appsData.length} app) và FEATURED_APPS_DATA (${featuredAppsData.length} app)`);

  } catch (error) {
    console.error('\n❌ Có lỗi xảy ra trong quá trình build:', error);
    process.exitCode = 1;
  }
}

buildAppsData();
