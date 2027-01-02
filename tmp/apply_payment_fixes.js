const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const write = (rel, text) => fs.writeFileSync(path.join(root, rel), text);
const replaceOnce = (text, oldText, newText, label) => {
  const count = text.split(oldText).length - 1;
  if (count !== 1) throw new Error(`${label}: expected 1 match, got ${count}`);
  return text.replace(oldText, newText);
};

// 1. Checkout controller: lifecycle reconciliation + failure handling.
{
  const rel = 'client_app/lib/app/modules/checkout/checkout_controller.dart';
  let s = read(rel);

  s = replaceOnce(
    s,
    'class CheckoutController extends GetxController {',
    'class CheckoutController extends GetxController with WidgetsBindingObserver {',
    'controller mixin'
  );

  s = replaceOnce(
    s,
    '  bool _checkoutDialogOpen = false;\n',
    '  bool _checkoutDialogOpen = false;\n  Timer? _reconcileTimer;\n',
    'controller timer field'
  );

  s = replaceOnce(
    s,
    '  @override\n  void onInit() {\n    super.onInit();\n',
    '  @override\n  void onInit() {\n    super.onInit();\n    WidgetsBinding.instance.addObserver(this);\n',
    'controller onInit observer'
  );

  s = replaceOnce(
    s,
    '  final RxString paymentFailureMessage = \'\'.obs;\n',
    '  final RxString paymentFailureMessage = \'\'.obs;\n\n  bool get hasPendingVerification => _pendingVerification != null;\n',
    'controller pending verification getter'
  );

  s = replaceOnce(
    s,
    '    _openPaymentDialog();\n    await _beginRazorpayCheckout();\n',
    "    if (!_openPaymentDialog()) {\n      isProcessing.value = false;\n      _paymentAttemptActive = false;\n      showSafeSnackbar(\n        'Payment Error',\n        'Unable to show the payment window. Please try again.',\n      );\n      return;\n    }\n\n    await _beginRazorpayCheckout();\n",
    'placeOrder dialog failure handling'
  );

  s = replaceOnce(
    s,
    '  void _openPaymentDialog() {\n    if (_checkoutDialogOpen) return;\n    final ctx = Get.overlayContext ?? Get.context;\n    if (ctx == null) return;\n    _checkoutDialogOpen = true;\n    Get.dialog<void>(\n      CheckoutPaymentDialog(controller: this),\n      barrierDismissible: false,\n    ).whenComplete(() {\n      _checkoutDialogOpen = false;\n    });\n  }\n',
    '  bool _openPaymentDialog() {\n    if (_checkoutDialogOpen) return true;\n    final ctx = Get.overlayContext ?? Get.context;\n    if (ctx == null) return false;\n    _checkoutDialogOpen = true;\n    Get.dialog<void>(\n      CheckoutPaymentDialog(controller: this),\n      barrierDismissible: false,\n    ).whenComplete(() {\n      _checkoutDialogOpen = false;\n    });\n    return true;\n  }\n',
    'open payment dialog returns bool'
  );

  s = replaceOnce(
    s,
    "    final opened = _native!.open(options);\n    if (!opened) {\n      _setFailure(\n        CheckoutPaymentStage.failed,\n        'Unable to open Razorpay Checkout. Please try again.',\n      );\n    }\n",
    "    var opened = false;\n    try {\n      opened = _native!.open(options);\n    } catch (_) {\n      opened = false;\n    }\n    if (!opened) {\n      _setFailure(\n        CheckoutPaymentStage.failed,\n        'Unable to open Razorpay Checkout. Please try again.',\n      );\n    }\n",
    'native open exception handling'
  );

  s = replaceOnce(
    s,
    '  void _resetPaymentState() {\n    isProcessing.value = false;\n',
    '  void _resetPaymentState() {\n    _reconcileTimer?.cancel();\n    _reconcileTimer = null;\n    isProcessing.value = false;\n',
    'reset cancels reconcile timer'
  );

  s = replaceOnce(
    s,
    '  // --------------------------------------------------\n  // Native callback handlers\n  // --------------------------------------------------\n',
    `  // --------------------------------------------------
  // Lifecycle recovery for a lost native checkout callback
  // --------------------------------------------------

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) return;
    if (!_isRazorpayNativeSupported) return;
    if (paymentStage.value != CheckoutPaymentStage.processingPayment) return;
    if (_pendingSession == null) return;

    _reconcileTimer?.cancel();
    _reconcileTimer = Timer(const Duration(milliseconds: 900), () {
      if (!isClosed &&
          paymentStage.value == CheckoutPaymentStage.processingPayment) {
        unawaited(_reconcilePendingNativePayment());
      }
    });
  }

  Future<void> _reconcilePendingNativePayment() async {
    final session = _pendingSession;
    if (session == null || _verificationInProgress) return;

    try {
      final status = await _orderRepo.getCheckoutStatus(
        session.razorpayOrderId,
        reconcile: true,
      );
      final statusText = (status['status'] ?? '').toString().toLowerCase();
      final paymentStatus =
          (status['paymentStatus'] ?? '').toString().toLowerCase();
      final confirmed = status['verified'] == true ||
          paymentStatus == 'captured' ||
          paymentStatus == 'paid' ||
          statusText == 'success';

      if (confirmed) {
        paymentStage.value = CheckoutPaymentStage.success;
        paymentStatusMessage.value =
            'Payment successful. Your order is confirmed.';
        paymentFailureMessage.value = '';
        return;
      }

      if (paymentStage.value != CheckoutPaymentStage.processingPayment) return;

      if (statusText == 'failed' || paymentStatus == 'failed') {
        _setFailure(
          CheckoutPaymentStage.failed,
          'Payment failed. Please try again.',
        );
        return;
      }
      if (statusText == 'cancelled' || paymentStatus == 'cancelled') {
        _setFailure(
          CheckoutPaymentStage.cancelled,
          'Payment was cancelled.',
        );
        return;
      }

      _setFailure(
        CheckoutPaymentStage.verificationPending,
        'Payment was not confirmed by the server yet. Tap Retry Verification to check again.',
      );
    } catch (_) {
      if (paymentStage.value == CheckoutPaymentStage.processingPayment) {
        _setFailure(
          CheckoutPaymentStage.verificationPending,
          'Could not confirm the payment status. Tap Retry Verification to check again.',
        );
      }
    }
  }

  // --------------------------------------------------
  // Native callback handlers
  // --------------------------------------------------
`,
    'lifecycle recovery methods'
  );

  s = replaceOnce(
    s,
    '  @override\n  void onClose() {\n    _nativeSuccessSub?.cancel();\n',
    '  @override\n  void onClose() {\n    WidgetsBinding.instance.removeObserver(this);\n    _reconcileTimer?.cancel();\n    _nativeSuccessSub?.cancel();\n',
    'onClose cleanup'
  );

  write(rel, s);
}

// 2. Dialog: label Retry Payment when there is no verification payload.
{
  const rel = 'client_app/lib/app/widgets/checkout_payment_dialog.dart';
  let s = read(rel);
  s = replaceOnce(
    s,
    "          child: Text(\n            isVerificationPending ? 'Retry Verification' : 'Retry Payment',\n          ),",
    "          child: Text(\n            isVerificationPending && controller.hasPendingVerification\n                ? 'Retry Verification'\n                : 'Retry Payment',\n          ),",
    'retry button label'
  );
  write(rel, s);
}

// 3. Checkout Pay button: no CircularProgressIndicator.
{
  const rel = 'client_app/lib/app/modules/checkout/checkout_view.dart';
  let s = read(rel);
  s = replaceOnce(
    s,
    "              child: controller.isProcessing.value\n                  ? const SizedBox(\n                      width: 20,\n                      height: 20,\n                      child: CircularProgressIndicator(\n                        strokeWidth: 2,\n                        color: Colors.white,\n                      ),\n                    )\n                  : Text(",
    "              child: controller.isProcessing.value\n                  ? const Row(\n                      mainAxisSize: MainAxisSize.min,\n                      children: [\n                        Icon(Icons.hourglass_top_rounded,\n                            size: 16, color: Colors.white),\n                        SizedBox(width: 8),\n                        Text('Please wait...'),\n                      ],\n                    )\n                  : Text(",
    'checkout button spinner'
  );
  write(rel, s);
}

// 4. Desktop payment dialog: no CircularProgressIndicator.
{
  const rel = 'client_app/lib/app/widgets/desktop_payment_dialog.dart';
  let s = read(rel);
  s = replaceOnce(
    s,
    "            const CircularProgressIndicator(),\n            const SizedBox(height: 16),",
    "            const Icon(Icons.hourglass_top_rounded,\n                size: 48, color: Colors.blueGrey),\n            const SizedBox(height: 16),",
    'desktop dialog spinner'
  );
  write(rel, s);
}

console.log('payment fixes applied');
