const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '../..');
const file = (rel) => path.join(ROOT, rel);
const read = (rel) => fs.readFileSync(file(rel), 'utf8').replace(/\r\n/g, '\n');
const write = (rel, s) => fs.writeFileSync(file(rel), s);
function rep(rel, oldStr, newStr) {
  let s = read(rel);
  if (!s.includes(oldStr)) throw new Error(`NOT FOUND in ${rel}: ${oldStr.slice(0, 100)}`);
  s = s.replace(oldStr, newStr);
  write(rel, s);
  console.log('edited', rel);
}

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
  if (!s.includes('package:rkp_localization')) {
    s = s.replace("import 'package:get/get.dart';", "import 'package:get/get.dart';\nimport 'package:rkp_localization/rkp_localization.dart';");
    write(rel, s);
    console.log('edited', rel);
  }
}
console.log('DELIVERY EDITS DONE');
