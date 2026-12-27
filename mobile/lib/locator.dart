import 'core/api_client.dart';
import 'core/token_storage.dart';
import 'services/auth_service.dart';
import 'services/channel_service.dart';
import 'services/conversation_service.dart';
import 'services/notification_service.dart';
import 'services/order_service.dart';
import 'services/product_service.dart';
import 'services/retailer_service.dart';
import 'services/shop_service.dart';
import 'services/vendor_service.dart';
import 'state/auth_controller.dart';
import 'state/theme_controller.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Minimal service locator. Global `late final` singletons keep wiring simple to
/// reason about (no DI framework); initialized once in main() before runApp.
late final ApiClient apiClient;
late final AuthController authController;
late final RetailerService retailerService;
late final ShopService shopService;
late final VendorService vendorService;
late final ProductService productService;
late final NotificationService notificationService;
late final OrderService orderService;
late final ConversationService conversationService;
late final ChannelService channelService;
late final ThemeController themeController;

void setupLocator() {
  final tokenStorage = TokenStorage();
  themeController = ThemeController(const FlutterSecureStorage());
  apiClient = ApiClient(tokenStorage);
  authController = AuthController(AuthService(apiClient), tokenStorage);
  apiClient.onSessionExpired = authController.clearSession;
  retailerService = RetailerService(apiClient);
  shopService = ShopService(apiClient);
  vendorService = VendorService(apiClient);
  productService = ProductService(apiClient);
  notificationService = NotificationService(apiClient);
  orderService = OrderService(apiClient);
  conversationService = ConversationService(apiClient);
  channelService = ChannelService(apiClient);
}
