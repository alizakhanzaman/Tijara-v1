import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tijara_mobile/locator.dart';
import 'package:tijara_mobile/screens/login_screen.dart';
import 'package:tijara_mobile/screens/order_detail_screen.dart';
import 'package:tijara_mobile/screens/orders_list_screen.dart';
import 'package:tijara_mobile/services/order_service.dart';
import 'package:tijara_mobile/theme/app_theme.dart';

/// Orders search/filters, cancelling an order, and "Remember me", on a small
/// phone (360dp) with large text (1.3x). An overflow fails the test.
class _FakeOrders implements OrderService {
  final queries = <String>[];
  final cancelled = <String>[];
  String status = 'CONFIRMED';

  Map<String, dynamic> get _order => {
    'type': 'order',
    'order_id': 'abcdef12-0000',
    'status': status,
    'total_amount': '1500.00',
    'created_at': '2026-12-26T10:00:00.000Z',
    'platform': 'WHATSAPP',
    'platform_identifier': '923001234567',
    'item_count': 1,
  };

  @override
  Future<
    ({List<Map<String, dynamic>> orders, List<Map<String, dynamic>> drafts})
  >
  listOrders({String? status, String? channel, String? search}) async {
    queries.add('$status|$channel|$search');
    final hit = search != 'zzz';
    return (
      orders: hit ? [_order] : <Map<String, dynamic>>[],
      drafts: <Map<String, dynamic>>[],
    );
  }

  @override
  Future<Map<String, dynamic>> getOrder(String id) async => {
    ..._order,
    'items': [
      {
        'product_name': 'Kurti (Maroon / M)',
        'quantity': 1,
        'unit_price': '1500.00',
        'line_total': '1500.00',
      },
    ],
  };

  @override
  Future<bool> cancel(String id, {required bool isDraft}) async {
    cancelled.add(id);
    status = 'CANCELLED';
    return true;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final fake = _FakeOrders();
  setUpAll(() => orderService = fake);
  setUp(() {
    fake.queries.clear();
    fake.cancelled.clear();
    fake.status = 'CONFIRMED';
  });

  Future<void> show(WidgetTester tester, Widget screen, ThemeData theme) async {
    tester.view.physicalSize = const Size(360, 760);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: theme,
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(360, 760),
            textScaler: TextScaler.linear(1.3),
          ),
          child: screen,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  for (final (name, theme) in [
    ('light', AppTheme.light),
    ('dark', AppTheme.dark),
  ]) {
    testWidgets('orders can be searched and filtered ($name)', (tester) async {
      await show(tester, const OrdersListScreen(), theme);
      expect(fake.queries.last, 'null|null|');

      await tester.tap(find.text('Confirmed'));
      await tester.pumpAndSettle();
      expect(fake.queries.last, 'CONFIRMED|null|');

      await tester.ensureVisible(find.text('WhatsApp'));
      await tester.tap(find.text('WhatsApp'));
      await tester.pumpAndSettle();
      expect(fake.queries.last, 'CONFIRMED|WHATSAPP|');

      await tester.enterText(find.byType(TextField), ' zzz ');
      await tester.testTextInput.receiveAction(TextInputAction.search);
      await tester.pumpAndSettle();
      expect(fake.queries.last, 'CONFIRMED|WHATSAPP|zzz');
      expect(find.text('No matching orders'), findsOneWidget);

      await tester.ensureVisible(find.text('Clear filters'));
      await tester.tap(find.text('Clear filters'));
      await tester.pumpAndSettle();
      expect(fake.queries.last, 'null|null|');
      expect(find.text('No matching orders'), findsNothing);
    });

    testWidgets('an order can be cancelled, after confirming ($name)', (
      tester,
    ) async {
      await show(
        tester,
        const OrderDetailScreen(id: 'abcdef12-0000', isDraft: false),
        theme,
      );
      final button = find.text('Cancel order');
      await tester.scrollUntilVisible(
        button,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(button);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Keep it'));
      await tester.pumpAndSettle();
      expect(fake.cancelled, isEmpty);

      await tester.tap(button);
      await tester.pumpAndSettle();
      await tester.tap(button.last);
      await tester.pumpAndSettle();
      expect(fake.cancelled, ['abcdef12-0000']);
      // Reloaded as cancelled, so it can't be cancelled again.
      expect(button, findsNothing);
    });

    testWidgets('login offers "Remember me", off by default ($name)', (
      tester,
    ) async {
      await show(tester, const LoginScreen(), theme);
      Checkbox box() => tester.widget<Checkbox>(find.byType(Checkbox));
      expect(box().value, isFalse);
      await tester.ensureVisible(find.text('Remember me'));
      await tester.tap(find.text('Remember me'));
      await tester.pumpAndSettle();
      expect(box().value, isTrue);
    });
  }
}
