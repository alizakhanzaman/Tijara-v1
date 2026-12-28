import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:tijara_mobile/locator.dart';
import 'package:tijara_mobile/screens/dashboard/dashboard_screen.dart';
import 'package:tijara_mobile/screens/products_list/products_list_screen.dart';
import 'package:tijara_mobile/services/notification_service.dart';
import 'package:tijara_mobile/services/order_service.dart';
import 'package:tijara_mobile/services/product_service.dart';
import 'package:tijara_mobile/services/retailer_service.dart';
import 'package:tijara_mobile/services/shop_service.dart';
import 'package:tijara_mobile/state/auth_controller.dart';
import 'package:tijara_mobile/theme/app_theme.dart';

/// Low stock on Home opens only the low items, and the count matches that list.
/// Small phone (360dp), large text (1.3x): an overflow fails the test.
Map<String, dynamic> _p(String name, int qty, {bool parent = false}) => {
  'product_id': name,
  'product_name': name,
  'sku': 'SKU-1',
  'category': 'apparel',
  'price': '1200.00',
  'stock_quantity': qty,
  'low_stock_threshold': parent ? 0 : 3,
  'is_variant_parent': parent,
  'variant_count': parent ? 9 : 0,
};

class _FakeProducts implements ProductService {
  List<Map<String, dynamic>> low = [];

  @override
  Future<List<Map<String, dynamic>>> listProducts({
    String? category,
    String? search,
    bool lowStock = false,
  }) async =>
      lowStock ? low : [_p('T-Shirt', 0, parent: true), _p('Winter Shawl', 20)];

  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _FakeRetailer implements RetailerService {
  @override
  Future<Map<String, dynamic>> getProfile() async => {
    'user': {'full_name': 'Test Owner'},
    'profile': {'business_name': 'Test Shop'},
  };
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _FakeAuth implements AuthController {
  @override
  String get fullName => 'Test Owner';
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

// Everything else on Home is optional there: a failing call is simply skipped.
class _Off implements NotificationService, ShopService, OrderService {
  @override
  dynamic noSuchMethod(Invocation i) => throw StateError('off');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final products = _FakeProducts();
  setUpAll(() {
    authController = _FakeAuth();
    productService = products;
    retailerService = _FakeRetailer();
    notificationService = _Off();
    shopService = _Off();
    orderService = _Off();
  });

  Future<void> show(WidgetTester tester, ThemeData theme, String start) async {
    tester.view.physicalSize = const Size(360, 1100);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final router = GoRouter(
      initialLocation: start,
      routes: [
        GoRoute(path: '/dashboard', builder: (_, _) => const DashboardScreen()),
        GoRoute(
          path: '/products/low-stock',
          builder: (_, _) => const ProductsListScreen(lowStockOnly: true),
        ),
      ],
    );
    await tester.pumpWidget(
      MaterialApp.router(
        theme: theme,
        routerConfig: router,
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(1.3)),
          child: child!,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  for (final (name, theme) in [
    ('light', AppTheme.light),
    ('dark', AppTheme.dark),
  ]) {
    testWidgets('Low stock card opens only the low items ($name)', (t) async {
      products.low = [_p('T-Shirt (White / L)', 0)];
      await show(t, theme, '/dashboard');
      // One item, although the T-Shirt group itself holds no stock.
      expect(find.textContaining('1 product at or below'), findsOneWidget);

      await t.tap(find.text('LOW STOCK'));
      await t.pumpAndSettle();
      expect(find.text('T-Shirt (White / L)'), findsOneWidget);
      expect(find.text('Winter Shawl'), findsNothing);
      expect(find.text('New product'), findsNothing);

      // Restocked meanwhile: going back refreshes the number.
      products.low = [];
      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.textContaining('at or below'), findsNothing);
    });
  }

  testWidgets('the warning banner opens the same list', (t) async {
    products.low = [_p('Basmati Rice', 0)];
    await show(t, AppTheme.light, '/dashboard');
    await t.ensureVisible(find.text('View'));
    await t.tap(find.text('View'));
    await t.pumpAndSettle();
    expect(find.text('Basmati Rice'), findsOneWidget);
  });

  testWidgets('nothing low shows a clear message', (t) async {
    products.low = [];
    await show(t, AppTheme.light, '/products/low-stock');
    expect(find.text('Nothing is low in stock'), findsOneWidget);
  });
}
