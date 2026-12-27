part of '../dashboard_screen.dart';

/// Hero, setup nudge, KPIs and quick actions.
extension _DashboardSections on _DashboardScreenState {
  /// Time-of-day eyebrow above the greeting.
  String get _timeGreeting {
    final h = DateTime.now().hour;
    if (h < 12) return 'GOOD MORNING';
    if (h < 17) return 'GOOD AFTERNOON';
    return 'GOOD EVENING';
  }

  static const _weekdays = [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ];

  Widget _hero(BuildContext context) {
    final c = context.colors;
    final hero = brandHeroColor(c);
    final top = MediaQuery.paddingOf(context).top;
    const bone = Color(0xFFF5F0E6);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        JaaliBackground(
          color: hero,
          child: Stack(
            children: [
              const Positioned(
                right: -30,
                bottom: -20,
                child: FloatingCircle(size: 120),
              ),
              Padding(
                padding: EdgeInsets.fromLTRB(
                  AppSpacing.lg,
                  top + AppSpacing.sm,
                  AppSpacing.sm,
                  AppSpacing.lg,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const AppLogo(
                          size: 28,
                          variant: AppLogoVariant.horizontal,
                          onDark: true,
                        ),
                        const Spacer(),
                        Tooltip(
                          message: 'Notifications',
                          child: Material(
                            color: bone.withValues(alpha: 0.14),
                            shape: const CircleBorder(),
                            child: InkWell(
                              customBorder: const CircleBorder(),
                              onTap: () async {
                                await context.push('/notifications');
                                _load();
                              },
                              child: SizedBox(
                                width: 46,
                                height: 46,
                                child: Center(
                                  child: Badge(
                                    isLabelVisible: _unread > 0,
                                    label: Text('$_unread'),
                                    child: const Icon(
                                      Icons.notifications_outlined,
                                      color: bone,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                      ],
                    ),
                    const SizedBox(height: AppSpacing.lg),
                    Text(
                      _timeGreeting,
                      style: AppTypography.eyebrow(
                        color: bone.withValues(alpha: 0.8),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      'Assalam-o-Alaikum, $_firstName',
                      style: AppTypography.display(26, color: bone),
                    ),
                    const SizedBox(height: AppSpacing.xs),
                    Text(
                      '$_businessName · ${_weekdays[DateTime.now().weekday - 1]}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.bodyMedium.copyWith(
                        color: bone.withValues(alpha: 0.85),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        AwningEdge(color: hero),
      ],
    );
  }

  /// Small-caps section label with an optional "VIEW ALL" link.
  Widget _sectionLabel(String text, {String? action, VoidCallback? onAction}) {
    final c = context.colors;
    return Row(
      children: [
        Expanded(
          child: Text(
            text,
            style: AppTypography.eyebrow(color: c.textSecondary),
          ),
        ),
        if (action != null)
          TextButton(
            onPressed: onAction,
            style: TextButton.styleFrom(
              minimumSize: const Size(48, 40),
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
            ),
            child: Text(
              action,
              style: AppTypography.eyebrow(color: c.brand).copyWith(
                decoration: TextDecoration.underline,
                decorationColor: c.brand,
              ),
            ),
          ),
      ],
    );
  }

  Widget _setupCard(BuildContext context) {
    final c = context.colors;
    return AppCard(
      color: c.brandSurface,
      borderColor: c.brand.withValues(alpha: 0.25),
      radius: AppRadius.xl,
      onTap: () async {
        await context.push('/onboarding');
        _load();
      },
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(color: c.brand, shape: BoxShape.circle),
            child: Icon(Icons.rocket_launch_rounded, color: c.onBrand),
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Finish setting up your shop',
                  style: AppTypography.titleSmall.copyWith(
                    color: c.onBrandSurface,
                  ),
                ),
                Text(
                  'Logo, brand colour, channels & your first product.',
                  style: AppTypography.bodySmall.copyWith(
                    color: c.onBrandSurface.withValues(alpha: 0.85),
                  ),
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: 'Dismiss',
            icon: Icon(Icons.close_rounded, size: 18, color: c.onBrandSurface),
            onPressed: () => _set(() => _setupDismissed = true),
          ),
        ],
      ),
    );
  }

  /// Confirmed orders first (wide), then Products · Low stock · Unread alerts. Every card
  /// keeps its old destination. Vermillion is reserved for low stock.
  Widget _kpis(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _StatCard(
          index: 0,
          wide: true,
          icon: Icons.receipt_long_outlined,
          label: 'CONFIRMED ORDERS',
          caption: 'From chats and walk-ins',
          value: _confirmedOrders,
          placeholder: '—',
          onTap: () => context.go('/orders'),
        ),
        const SizedBox(height: AppSpacing.md),
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: _StatCard(
                  index: 1,
                  icon: Icons.inventory_2_outlined,
                  label: 'PRODUCTS',
                  value: _totalProducts,
                  onTap: () => context.go('/products'),
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: _StatCard(
                  index: 2,
                  icon: Icons.warning_amber_rounded,
                  label: 'LOW STOCK',
                  value: _lowStock,
                  alert: _lowStock > 0,
                  onTap: () => context.go('/products'),
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: _StatCard(
                  index: 3,
                  icon: Icons.notifications_active_outlined,
                  label: 'UNREAD',
                  value: _unread,
                  onTap: () async {
                    await context.push('/notifications');
                    _load();
                  },
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  /// MOYA-style circular tiles with line-art.
  Widget _quickActions(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: _CircleAction(
            index: 0,
            art: BrandArtKind.parcel,
            label: 'New order',
            onTap: () async {
              await context.push('/orders/manual');
              _load();
            },
          ),
        ),
        Expanded(
          child: _CircleAction(
            index: 1,
            art: BrandArtKind.crate,
            label: 'Add product',
            onTap: () async {
              await context.push('/products/new');
              _load();
            },
          ),
        ),
        Expanded(
          child: _CircleAction(
            index: 2,
            icon: Icons.local_shipping_outlined,
            label: 'Vendors',
            onTap: () => context.push('/vendors'),
          ),
        ),
        Expanded(
          child: _CircleAction(
            index: 3,
            art: BrandArtKind.aiChat,
            label: 'Channels',
            onTap: () => context.push('/channels'),
          ),
        ),
      ],
    );
  }
}
