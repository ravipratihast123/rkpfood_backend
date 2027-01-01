const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
function file(rel) { return path.join(ROOT, rel); }
function read(rel) { return fs.readFileSync(file(rel), 'utf8'); }
function write(rel, s) { fs.writeFileSync(file(rel), s); }
function rep(rel, oldStr, newStr, all = false) {
  let s = read(rel);
  if (!s.includes(oldStr)) throw new Error(`NOT FOUND in ${rel}: ${oldStr.slice(0, 80)}`);
  s = all ? s.split(oldStr).join(newStr) : s.replace(oldStr, newStr);
  write(rel, s);
  console.log('edited', rel);
}

// ---------------- pubspec dependencies ----------------
for (const app of ['client_app', 'seller_panel', 'admin_panel', 'delivery_man_app']) {
  const rel = `${app}/pubspec.yaml`;
  let s = read(rel);
  if (!s.includes('rkp_localization')) {
    if (!s.includes('  get: ^4.6.6\n')) throw new Error('get dep not found ' + app);
    s = s.replace('  get: ^4.6.6\n', '  get: ^4.6.6\n  rkp_localization:\n    path: ../shared_localization\n');
    write(rel, s);
    console.log('pubspec updated', app);
  }
}

// ---------------- client_app ----------------
write('client_app/lib/app/translations/app_translations.dart',
  "// Compatibility export. All applications now use the shared catalogue.\n" +
  "export 'package:rkp_localization/rkp_localization.dart' show AppTranslations;\n"
);
rep('client_app/lib/main.dart',
  "import 'app/translations/app_translations.dart';",
  "import 'app/translations/app_translations.dart';\nimport 'package:rkp_localization/rkp_localization.dart';"
);
rep('client_app/lib/main.dart',
  "  if (!Get.isRegistered<StorageService>()) {\n    Get.put(StorageService(), permanent: true);\n  }\n\n  runApp(const MyApp());",
  "  if (!Get.isRegistered<StorageService>()) {\n    Get.put(StorageService(), permanent: true);\n  }\n  if (!Get.isRegistered<LocaleController>()) {\n    Get.put<LocaleController>(LocaleController(), permanent: true);\n  }\n\n  runApp(const MyApp());"
);
rep('client_app/lib/main.dart',
  "Locale _initialLocale() {\n  final box = GetStorage();\n  final saved = box.read('preferredLanguage')?.toString();\n  if (saved == 'hi') return const Locale('hi', 'IN');\n  return const Locale('en', 'US');\n}\n\nclass MyApp extends StatelessWidget {",
  "class MyApp extends StatelessWidget {"
);
rep('client_app/lib/main.dart',
  "    final storageService = Get.find<StorageService>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: kIsWeb\n            ? 'R.K.P Food - Online Grocery & Daily Essentials Store'\n            : 'R.K.P Food',\n        debugShowCheckedModeBanner: false,\n        theme: AppTheme.lightTheme,\n        darkTheme: AppTheme.darkTheme,\n        themeMode: storageService.darkMode.value\n            ? ThemeMode.dark\n            : ThemeMode.light,\n        translations: AppTranslations(),\n        locale: _initialLocale(),\n        fallbackLocale: const Locale('en', 'US'),",
  "    final storageService = Get.find<StorageService>();\n    final localeController = Get.find<LocaleController>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: kIsWeb\n            ? 'R.K.P Food - Online Grocery & Daily Essentials Store'\n            : 'R.K.P Food',\n        debugShowCheckedModeBanner: false,\n        theme: RkpLocaleSupport.withDevanagari(AppTheme.lightTheme),\n        darkTheme: RkpLocaleSupport.withDevanagari(AppTheme.darkTheme),\n        themeMode: storageService.darkMode.value\n            ? ThemeMode.dark\n            : ThemeMode.light,\n        translations: AppTranslations(),\n        locale: LocaleService.localeFor(localeController.languageCode.value),\n        fallbackLocale: LocaleService.hindiLocale,\n        supportedLocales: RkpLocaleSupport.supportedLocales,\n        localizationsDelegates: RkpLocaleSupport.delegates,"
);
rep('client_app/lib/app/modules/profile/profile_view.dart',
  "import '../../controllers/language_controller.dart';",
  "import 'package:rkp_localization/rkp_localization.dart';"
);
rep('client_app/lib/app/modules/profile/profile_view.dart',
  "                    // Language selector card\n                    _card(\n                      palette,\n                      child: Row(\n                        children: [\n                          _iconTile(Icons.language_rounded, AppColors.info),\n                          const SizedBox(width: 12),\n                          Expanded(\n                            child: Text(\n                              'language'.tr,\n                              style: TextStyle(\n                                color: palette.textPrimary,\n                                fontWeight: FontWeight.w600,\n                                fontSize: 15,\n                              ),\n                            ),\n                          ),\n                          DropdownButton<String>(\n                            value: Get.find<LanguageController>().languageCode.value,\n                            underline: const SizedBox.shrink(),\n                            items: const [\n                              DropdownMenuItem(value: 'en', child: Text('English')),\n                              DropdownMenuItem(value: 'hi', child: Text('हिन्दी')),\n                            ],\n                            onChanged: (value) {\n                              if (value == null) return;\n                              Get.find<LanguageController>().changeLanguage(value);\n                            },\n                          ),\n                        ],\n                      ),\n                    ),",
  "                    // Shared global language selector\n                    const LanguageSelector(),"
);
// Client binding: use shared controller and sync preference to backend.
rep('client_app/lib/app/bindings/initial_binding.dart',
  "import '../controllers/language_controller.dart';",
  "import 'package:rkp_localization/rkp_localization.dart';"
);
rep('client_app/lib/app/bindings/initial_binding.dart',
  "    if (!Get.isRegistered<LanguageController>()) {\n      Get.put(LanguageController(), permanent: true);\n    }",
  "    if (!Get.isRegistered<LocaleController>()) {\n      Get.put<LocaleController>(LocaleController(), permanent: true);\n    }\n    final localeController = Get.find<LocaleController>();\n    localeController.onLanguageChanged = (code) async {\n      try {\n        await Get.find<ApiClient>().put('/auth/language-preference', data: {'language': code});\n      } catch (_) {}\n    };"
);

// ---------------- seller_panel ----------------
rep('seller_panel/lib/main.dart',
  "import 'package:flutter/material.dart';",
  "import 'package:flutter/material.dart';\nimport 'package:rkp_localization/rkp_localization.dart';"
);
rep('seller_panel/lib/main.dart',
  "  Get.put<StorageService>(storage, permanent: true);",
  "  Get.put<StorageService>(storage, permanent: true);\n  if (!Get.isRegistered<LocaleController>()) {\n    Get.put<LocaleController>(LocaleController(), permanent: true);\n  }"
);
rep('seller_panel/lib/main.dart',
  "    final storage = Get.find<StorageService>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: 'R.K.P Food Seller',\n        debugShowCheckedModeBanner: false,\n        theme: AppTheme.lightTheme,\n        darkTheme: AppTheme.darkTheme,\n        themeMode: storage.darkMode.value ? ThemeMode.dark : ThemeMode.light,\n        initialBinding: InitialBinding(),\n        initialRoute: AppPages.initial,\n        getPages: AppPages.routes,\n      ),\n    );",
  "    final storage = Get.find<StorageService>();\n    final localeController = Get.find<LocaleController>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: 'R.K.P Food Seller',\n        debugShowCheckedModeBanner: false,\n        theme: RkpLocaleSupport.withDevanagari(AppTheme.lightTheme),\n        darkTheme: RkpLocaleSupport.withDevanagari(AppTheme.darkTheme),\n        themeMode: storage.darkMode.value ? ThemeMode.dark : ThemeMode.light,\n        translations: AppTranslations(),\n        locale: LocaleService.localeFor(localeController.languageCode.value),\n        fallbackLocale: LocaleService.hindiLocale,\n        supportedLocales: RkpLocaleSupport.supportedLocales,\n        localizationsDelegates: RkpLocaleSupport.delegates,\n        initialBinding: InitialBinding(),\n        initialRoute: AppPages.initial,\n        getPages: AppPages.routes,\n      ),\n    );"
);
rep('seller_panel/lib/app/modules/profile/profile_view.dart',
  "import 'package:get_storage/get_storage.dart';",
  "import 'package:rkp_localization/rkp_localization.dart';"
);
rep('seller_panel/lib/app/modules/profile/profile_view.dart',
  "const Card(\n                    child: Padding(\n                      padding: EdgeInsets.all(20),\n                      child: _LanguagePreferenceCard(),\n                    ),\n                  ),",
  "const LanguageSelector(),"
);
{
  const rel = 'seller_panel/lib/app/modules/profile/profile_view.dart';
  let s = read(rel);
  const idx = s.indexOf('class _LanguagePreferenceCard');
  if (idx < 0) throw new Error('seller language card class not found');
  s = s.slice(0, idx).trimEnd() + '\n';
  write(rel, s);
}
for (const [label, key] of [
  ['Dashboard', 'dashboard'], ['Products', 'products'], ['Orders', 'orders'],
  ['Customers', 'customers'], ['Invoices', 'invoices'], ['Subscription', 'subscriptions'],
  ['KYC', 'kyc'], ['Store Profile', 'profile'],
]) {
  rep('seller_panel/lib/app/widgets/sidebar_layout.dart', `label: '${label}',`, `label: '${key}'.tr,`);
}
rep('seller_panel/lib/app/widgets/sidebar_layout.dart',
  "                  title: const Text(\n                    'Dark Mode',\n                    style: TextStyle(color: Color(0xFFCBD5E1), fontSize: 13),\n                  ),",
  "                  title: Text(\n                    'dark_mode'.tr,\n                    style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 13),\n                  ),"
);
rep('seller_panel/lib/app/widgets/sidebar_layout.dart',
  "                  : const Text(\n                      'Logout',\n                      style: TextStyle(color: Colors.redAccent),\n                    ),",
  "                  : Text(\n                      'logout'.tr,\n                      style: const TextStyle(color: Colors.redAccent),\n                    ),"
);

// ---------------- admin_panel ----------------
rep('admin_panel/lib/main.dart',
  "import 'package:flutter/material.dart';",
  "import 'package:flutter/material.dart';\nimport 'package:rkp_localization/rkp_localization.dart';"
);
rep('admin_panel/lib/main.dart',
  "  Get.put<StorageService>(storage, permanent: true);",
  "  Get.put<StorageService>(storage, permanent: true);\n  if (!Get.isRegistered<LocaleController>()) {\n    Get.put<LocaleController>(LocaleController(), permanent: true);\n  }"
);
rep('admin_panel/lib/main.dart',
  "    final storage = Get.find<StorageService>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: AppConstants.appName,\n        debugShowCheckedModeBanner: false,\n        theme: AppTheme.lightTheme,\n        darkTheme: AppTheme.darkTheme,\n        themeMode: storage.darkMode.value ? ThemeMode.dark : ThemeMode.light,\n        initialBinding: InitialBinding(),\n        initialRoute: AppPages.initial,\n        getPages: AppPages.routes,\n      ),\n    );",
  "    final storage = Get.find<StorageService>();\n    final localeController = Get.find<LocaleController>();\n\n    return Obx(\n      () => GetMaterialApp(\n        title: AppConstants.appName,\n        debugShowCheckedModeBanner: false,\n        theme: RkpLocaleSupport.withDevanagari(AppTheme.lightTheme),\n        darkTheme: RkpLocaleSupport.withDevanagari(AppTheme.darkTheme),\n        themeMode: storage.darkMode.value ? ThemeMode.dark : ThemeMode.light,\n        translations: AppTranslations(),\n        locale: LocaleService.localeFor(localeController.languageCode.value),\n        fallbackLocale: LocaleService.hindiLocale,\n        supportedLocales: RkpLocaleSupport.supportedLocales,\n        localizationsDelegates: RkpLocaleSupport.delegates,\n        initialBinding: InitialBinding(),\n        initialRoute: AppPages.initial,\n        getPages: AppPages.routes,\n      ),\n    );"
);
write('admin_panel/lib/app/modules/settings/language_preference_card.dart',
  "import 'package:flutter/material.dart';\nimport 'package:rkp_localization/rkp_localization.dart';\n\n/// Compatibility wrapper around the shared global language selector.\nclass LanguagePreferenceCard extends StatelessWidget {\n  const LanguagePreferenceCard({super.key});\n\n  @override\n  Widget build(BuildContext context) => const LanguageSelector();\n}\n"
);
rep('admin_panel/lib/app/modules/settings/settings_view.dart',
  "      title: 'Company & Invoice Settings',",
  "      title: 'company_settings'.tr,"
);
for (const [label, key] of [
  ['Dashboard', 'dashboard'], ['Sellers', 'sellers'], ['Products Approval', 'product_approval'],
  ['Categories', 'categories'], ['Client Banners', 'client_banners'], ['Orders', 'orders'],
  ['Invoices', 'invoices'], ['Coupons', 'coupons'], ['Scratch & Cashback', 'scratch_cashback'],
  ['Subscription Plans', 'subscription_plans'], ['Seller Subscriptions', 'seller_subscriptions'],
  ['Users', 'user_management'], ['Delivery Partners', 'delivery_partners'],
  ['Delivery Management', 'delivery_management'], ['Company Settings', 'company_settings'],
]) {
  rep('admin_panel/lib/app/widgets/sidebar_layout.dart', `'${label}', AppRoutes`, `'${key}'.tr, AppRoutes`);
}
rep('admin_panel/lib/app/widgets/sidebar_layout.dart',
  "                  title: const Text(\n                    'Dark Mode',\n                    style: TextStyle(color: Color(0xFFCBD5E1), fontSize: 13),\n                  ),",
  "                  title: Text(\n                    'dark_mode'.tr,\n                    style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 13),\n                  ),"
);
rep('admin_panel/lib/app/widgets/sidebar_layout.dart',
  "              title: collapsed ? null : const Text('Logout', style: TextStyle(color: Colors.redAccent)),",
  "              title: collapsed ? null : Text('logout'.tr, style: const TextStyle(color: Colors.redAccent)),"
);

// ---------------- delivery_man_app ----------------
rep('delivery_man_app/lib/main.dart',
  "import 'package:flutter/material.dart';",
  "import 'package:flutter/material.dart';\nimport 'package:get_storage/get_storage.dart';\nimport 'package:rkp_localization/rkp_localization.dart';"
);
rep('delivery_man_app/lib/main.dart',
  "  WidgetsFlutterBinding.ensureInitialized();\n  final storage = StorageService();",
  "  WidgetsFlutterBinding.ensureInitialized();\n  await GetStorage.init();\n  if (!Get.isRegistered<LocaleController>()) {\n    Get.put<LocaleController>(LocaleController(), permanent: true);\n  }\n  final storage = StorageService();"
);
rep('delivery_man_app/lib/main.dart',
  "    return GetMaterialApp(\n      title: 'R.K.P Food Delivery',\n      debugShowCheckedModeBanner: false,\n      theme: AppTheme.light,\n      initialRoute: initialRoute,\n      getPages: AppPages.routes,\n    );",
  "    final localeController = Get.find<LocaleController>();\n    return Obx(\n      () => GetMaterialApp(\n        title: 'R.K.P Food Delivery',\n        debugShowCheckedModeBanner: false,\n        theme: RkpLocaleSupport.withDevanagari(AppTheme.light),\n        translations: AppTranslations(),\n        locale: LocaleService.localeFor(localeController.languageCode.value),\n        fallbackLocale: LocaleService.hindiLocale,\n        supportedLocales: RkpLocaleSupport.supportedLocales,\n        localizationsDelegates: RkpLocaleSupport.delegates,\n        initialRoute: initialRoute,\n        getPages: AppPages.routes,\n      ),\n    );"
);
rep('delivery_man_app/lib/app/modules/shell/main_shell.dart',
  "            destinations: const [\n              NavigationDestination(\n                icon: Icon(Icons.dashboard_outlined),\n                selectedIcon: Icon(Icons.dashboard_rounded, color: AppColors.primary),\n                label: 'Home',\n              ),\n              NavigationDestination(\n                icon: Icon(Icons.delivery_dining_outlined),\n                selectedIcon: Icon(Icons.delivery_dining_rounded, color: AppColors.primary),\n                label: 'Deliveries',\n              ),\n              NavigationDestination(\n                icon: Icon(Icons.history_rounded),\n                selectedIcon: Icon(Icons.history_rounded, color: AppColors.primary),\n                label: 'History',\n              ),\n              NavigationDestination(\n                icon: Icon(Icons.person_outline_rounded),\n                selectedIcon: Icon(Icons.person_rounded, color: AppColors.primary),\n                label: 'Profile',\n              ),\n            ],",
  "            destinations: [\n              NavigationDestination(\n                icon: const Icon(Icons.dashboard_outlined),\n                selectedIcon: const Icon(Icons.dashboard_rounded, color: AppColors.primary),\n                label: 'home'.tr,\n              ),\n              NavigationDestination(\n                icon: const Icon(Icons.delivery_dining_outlined),\n                selectedIcon: const Icon(Icons.delivery_dining_rounded, color: AppColors.primary),\n                label: 'deliveries'.tr,\n              ),\n              NavigationDestination(\n                icon: const Icon(Icons.history_rounded),\n                selectedIcon: const Icon(Icons.history_rounded, color: AppColors.primary),\n                label: 'history'.tr,\n              ),\n              NavigationDestination(\n                icon: const Icon(Icons.person_outline_rounded),\n                selectedIcon: const Icon(Icons.person_rounded, color: AppColors.primary),\n                label: 'profile'.tr,\n              ),\n            ],"
);
rep('delivery_man_app/lib/app/modules/profile/profile_view.dart',
  "import 'package:flutter/material.dart';",
  "import 'package:flutter/material.dart';\nimport 'package:rkp_localization/rkp_localization.dart';"
);
rep('delivery_man_app/lib/app/modules/profile/profile_view.dart',
  "              const SizedBox(height: 16),\n              Card(\n                child: Column(\n                  children: [\n                    _tile(\n                      icon: Icons.two_wheeler_rounded,",
  "              const SizedBox(height: 16),\n              const LanguageSelector(),\n              const SizedBox(height: 16),\n              Card(\n                child: Column(\n                  children: [\n                    _tile(\n                      icon: Icons.two_wheeler_rounded,"
);
rep('delivery_man_app/lib/app/modules/profile/profile_view.dart',
  "              const Text(\n                'Profile',\n                style: TextStyle(\n                  fontSize: 22,\n                  fontWeight: FontWeight.w800,\n                  color: AppColors.textPrimary,\n                ),\n              ),",
  "              Text(\n                'profile'.tr,\n                style: const TextStyle(\n                  fontSize: 22,\n                  fontWeight: FontWeight.w800,\n                  color: AppColors.textPrimary,\n                ),\n              ),"
);
rep('delivery_man_app/lib/app/modules/profile/profile_view.dart',
  "                  label: const Text(\n                    'Logout',\n                    style: TextStyle(\n                      color: AppColors.error,\n                      fontWeight: FontWeight.w700,\n                    ),\n                  ),",
  "                  label: Text(\n                    'logout'.tr,\n                    style: const TextStyle(\n                      color: AppColors.error,\n                      fontWeight: FontWeight.w700,\n                    ),\n                  ),"
);
rep('delivery_man_app/lib/app/services/api_client.dart',
  "  String extractError(dynamic e, {String fallback = 'Something went wrong'}) {\n    if (e is DioException) {\n      final data = e.response?.data;\n      if (data is Map && data['message'] != null) {\n        return data['message'].toString();\n      }\n      if (e.type == DioExceptionType.connectionTimeout ||\n          e.type == DioExceptionType.receiveTimeout ||\n          e.type == DioExceptionType.connectionError) {\n        return 'Network error. Check your internet connection.';\n      }\n      return e.message ?? fallback;\n    }\n    return e.toString();\n  }",
  "  String extractError(dynamic e, {String fallback = 'Something went wrong'}) {\n    if (e is DioException) {\n      final data = e.response?.data;\n      if (data is Map) {\n        return LocaleHelper.apiMessage(data);\n      }\n      if (e.type == DioExceptionType.connectionTimeout ||\n          e.type == DioExceptionType.receiveTimeout ||\n          e.type == DioExceptionType.connectionError) {\n        return 'error_network'.tr;\n      }\n      return LocaleHelper.fromCode(null);\n    }\n    return LocaleHelper.fromCode(null);\n  }"
);
{
  const rel = 'delivery_man_app/lib/app/services/api_client.dart';
  let s = read(rel);
  if (!s.includes("package:rkp_localization")) {
    s = s.replace("import 'package:get/get.dart';", "import 'package:get/get.dart';\nimport 'package:rkp_localization/rkp_localization.dart';");
    write(rel, s);
    console.log('edited', rel);
  }
}

console.log('ALL EDITS APPLIED');
