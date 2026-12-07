import {
  safeIntToBigInt,
  type ApiErrorCode,
  type ProductSoldBy,
  type ProductUnitType,
  type ScaleValueType,
  type StockMovementType,
  type StoreFeatureKey,
  type UserRole,
} from '@codro/shared';

const EGP_INPUT_RE = /^\d+(?:\.\d{1,2})?$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Formats integer piastres into an EGP decimal string (e.g. `12550` -> `"125.50"`)
 * using `BigInt` integer arithmetic only (zero floats).
 */
export function formatPiastresToEgp(piastres: number | bigint): string {
  const value =
    typeof piastres === 'bigint' ? piastres : safeIntToBigInt(piastres);
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${whole.toString()}.${frac}`;
}

/**
 * Parses a non-negative EGP decimal string (up to 2 fractional digits) into
 * integer piastres (`number` safe integer) using `BigInt` only (zero floats).
 * Returns `null` if invalid or outside safe integer bounds.
 */
export function parseEgpToPiastres(input: string): number | null {
  const trimmed = input.trim();
  if (!EGP_INPUT_RE.test(trimmed)) {
    return null;
  }
  const dotIndex = trimmed.indexOf('.');
  const whole =
    dotIndex === -1 ? BigInt(trimmed) : BigInt(trimmed.slice(0, dotIndex));
  const frac =
    dotIndex === -1 ? 0n : BigInt(trimmed.slice(dotIndex + 1).padEnd(2, '0'));
  const piastres = whole * 100n + frac;
  if (piastres > MAX_SAFE_BIGINT) {
    return null;
  }
  return Number(piastres);
}

/**
 * Formats basis points (0..10000) to a percentage string (e.g. `500` -> `"5.00%"`)
 * using integer division/modulo only.
 */
export function formatBpsToPercent(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0) {
    return '0.00%';
  }
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100).padStart(2, '0');
  return `${whole}.${frac}%`;
}

export const ar = {
  appName: 'كودرو كاشير',
  loading: 'جاري التحميل...',
  currency: 'ج.م',
  common: {
    save: 'حفظ',
    saving: 'جاري الحفظ...',
    cancel: 'إلغاء',
    edit: 'تعديل',
    delete: 'حذف',
    confirmDelete: 'تأكيد الحذف',
    add: 'إضافة',
    search: 'بحث',
    all: 'الكل',
    yes: 'نعم',
    no: 'لا',
    enabled: 'مفعّل',
    disabled: 'معطّل',
    active: 'نشط',
    inactive: 'غير نشط',
    actions: 'الإجراءات',
    none: '—',
    backHome: 'العودة للرئيسية',
    forbiddenTitle: 'غير مصرح لك بالوصول (403)',
    forbiddenManagerMessage: 'هذه الصفحة مخصصة لمالك المتجر أو المدير فقط.',
    forbiddenOwnerMessage: 'هذه الصفحة مخصصة لمالك المتجر فقط.',
  },
  roles: {
    owner: 'مالك المتجر',
    manager: 'مدير',
    cashier: 'كاشير',
  } satisfies Record<UserRole, string>,
  nav: {
    home: 'الرئيسية',
    products: 'المنتجات',
    stock: 'استلام مخزون',
    scaleConfigs: 'إعدادات الميزان',
    settings: 'إعدادات المتجر',
    users: 'إدارة المستخدمين',
    logout: 'تسجيل الخروج',
  },
  login: {
    title: 'تسجيل الدخول',
    subtitle: 'أدخل اسم المستخدم وكلمة المرور للمتابعة',
    usernameLabel: 'اسم المستخدم',
    usernamePlaceholder: 'مثال: owner',
    passwordLabel: 'كلمة المرور',
    passwordPlaceholder: '••••••••',
    submit: 'دخول',
    submitting: 'جاري التحقق...',
  },
  home: {
    welcome: 'مرحباً بك',
    storeLabel: 'المتجر',
    usernameLabel: 'اسم المستخدم',
    roleLabel: 'الصلاحية',
    manageUsersCta: 'فتح إدارة المستخدمين',
    quickNavTitle: 'الأقسام المتاحة',
    productsCardDesc: 'استعراض والبحث عن المنتجات والأسعار والباركود',
    stockCardDesc: 'استلام البضائع وتحديث أرصدة المخزون وسجل الحركات',
    scaleConfigsCardDesc: 'تهيئة تنسيقات باركود الميزان والتعلم من ملصق عينة',
    settingsCardDesc: 'تفعيل ميزات المتجر، إعدادات الفاتورة، والتصنيفات',
    usersCardDesc: 'إنشاء وتعديل حسابات الموظفين والصلاحيات',
    phaseNotice:
      'المرحلة الثالثة: إدارة المنتجات، الأصناف الموزونة، واستلام المخزون جاهزة. سيتم إضافة شاشة البيع في المرحلة التالية.',
  },
  users: {
    title: 'إدارة المستخدمين',
    backHome: 'العودة للرئيسية',
    forbiddenTitle: 'غير مصرح لك بالوصول (403)',
    forbiddenMessage: 'هذه الصفحة مخصصة لمالك المتجر فقط.',
    createTitle: 'إضافة مستخدم جديد',
    fullNameLabel: 'الاسم الكامل',
    usernameLabel: 'اسم المستخدم',
    roleLabel: 'الصلاحية',
    passwordLabel: 'كلمة المرور (8 أحرف على الأقل)',
    createSubmit: 'إنشاء مستخدم',
    creating: 'جاري الإنشاء...',
    createdSuccess: 'تم إنشاء المستخدم بنجاح.',
    listTitle: 'المستخدمون المسجلون',
    colName: 'الاسم',
    colUsername: 'اسم المستخدم',
    colRole: 'الصلاحية',
    colStatus: 'الحالة',
    colAction: 'الإجراء',
    statusActive: 'نشط',
    statusInactive: 'معطّل',
    deactivate: 'تعطيل',
    activate: 'تفعيل',
    selfBadge: 'الحساب الحالي',
  },
  units: {
    soldBy: {
      unit: 'بالقطعة',
      weight: 'بالوزن',
    } satisfies Record<ProductSoldBy, string>,
    unitType: {
      piece: 'قطعة',
      kg: 'كيلوجرام',
      g: 'جرام',
    } satisfies Record<ProductUnitType, string>,
  },
  scaleValueTypes: {
    weight: 'وزن',
    price: 'سعر',
  } satisfies Record<ScaleValueType, string>,
  movementTypes: {
    sale: 'بيع',
    purchase: 'شراء / استلام',
    return: 'مرتجع',
    adjustment: 'تسوية مخزون',
    void: 'إلغاء فاتورة',
    stocktake: 'جرد',
  } satisfies Record<StockMovementType, string>,
  features: {
    weighted_items: {
      label: 'الأصناف الموزونة وباركود الميزان',
      description: 'السماح بمنتجات الوزن (كجم/جم) وقراءة ملصقات الميزان.',
    },
    credit_sales: {
      label: 'البيع الآجل',
      description: 'البيع على الحساب ومتابعة أرصدة العملاء.',
    },
    returns: {
      label: 'المرتجعات والاسترداد',
      description: 'قبول مرتجعات الفواتير وإرجاع الكميات للمخزون.',
    },
    suppliers_purchases: {
      label: 'الموردون والمشتريات',
      description: 'إدارة فواتير الموردين وأوامر الشراء.',
    },
    stocktake: {
      label: 'الجرد الفعلي',
      description: 'تسجيل جلسات الجرد وتسوية فروقات المخزون.',
    },
    price_checker: {
      label: 'جهاز فحص الأسعار',
      description: 'شاشة عرض الأسعار للعملاء عبر الشبكة المحلية.',
    },
    public_catalog: {
      label: 'الكتالوج العام للمتجر',
      description: 'عرض المنتجات المنشورة وتوفرها عبر واجهة عامة للقراءة فقط.',
    },
    eta_receipt: {
      label: 'الإيصال الإلكتروني (مصلحة الضرائب)',
      description: 'إرسال الإيصالات إلكترونياً لمنظومة الضرائب المصرية.',
    },
  } satisfies Record<StoreFeatureKey, { label: string; description: string }>,
  products: {
    title: 'إدارة المنتجات',
    searchPlaceholder: 'ابحث بالاسم أو SKU أو امسح الباركود...',
    categoryFilterLabel: 'تصفية حسب التصنيف',
    addProductBtn: 'إضافة منتج جديد',
    importCsvBtn: 'استيراد من CSV',
    emptyList: 'لا توجد منتجات مطابقة لنتيجة البحث.',
    barcodeMatchedPrefix: 'تم العثور على المنتج عبر الباركود:',
    scalePreviewWeight: 'الوزن المقروء من الملصق:',
    scalePreviewPrice: 'السعر المقروء من الملصق:',
    packBadgePrefix: 'عبوة ×',
    primaryBadge: 'أساسي',
    publishedBadge: 'منشور',
    unpublishedBadge: 'غير منشور',
    colSku: 'SKU',
    colName: 'الاسم',
    colCategory: 'التصنيف',
    colSoldBy: 'الوحدة',
    colCostPrice: 'التكلفة (ج.م)',
    colSellingPrice: 'سعر البيع (ج.م)',
    colStock: 'المخزون',
    colBarcodes: 'الباركود',
    createModalTitle: 'إضافة منتج جديد',
    editModalTitle: 'تعديل المنتج',
    skuLabel: 'رمز الصنف (SKU)',
    nameArLabel: 'الاسم بالعربية',
    nameEnLabel: 'الاسم بالإنجليزية (اختياري)',
    slugLabel: 'الرابط المختصر (Slug)',
    slugPlaceholder: 'مثال: fresh-milk-1l',
    categoryLabel: 'التصنيف',
    noCategoryOption: 'بدون تصنيف',
    primaryBarcodeLabel: 'الباركود الأساسي (امسح بالاسكانر + Enter)',
    primaryBarcodePlaceholder: 'امسح الباركود أو اكتبه واضغط Enter',
    packQuantityLabel: 'كمية العبوة',
    soldByLabel: 'طريقة البيع',
    unitTypeLabel: 'وحدة القياس',
    weightedDisabledNote:
      'ميزة الأصناف الموزونة معطلة حالياً. لتفعيلها انتقل إلى إعدادات المتجر.',
    costPriceLabel: 'سعر التكلفة (ج.م)',
    sellingPriceLabel: 'سعر البيع (ج.م)',
    initialStockLabel: 'الرصيد الافتتاحي',
    lowStockThresholdLabel: 'حد التنبيه لانخفاض المخزون (اختياري)',
    vatRateBpsLabel: 'نسبة الضريبة (نقاط أساس، مثال 1400 = 14%)',
    itemCodeLabel: 'كود الصنف على الميزان (اختياري)',
    isPublishedLabel: 'نشر في الكتالوج العام',
    barcodesSectionTitle: 'الباركود الإضافية للمنتج',
    extraBarcodePlaceholder: 'امسح أو أدخل باركود إضافي',
    addBarcodeBtn: 'إضافة باركود',
    isPrimaryBarcodeLabel: 'باركود أساسي',
    createdSuccess: 'تم إنشاء المنتج بنجاح.',
    updatedSuccess: 'تم تحديث المنتج بنجاح.',
    deletedSuccess: 'تم حذف المنتج (أرشفة) بنجاح.',
    barcodeAddedSuccess: 'تمت إضافة الباركود للمنتج.',
    barcodeDeletedSuccess: 'تم حذف الباركود.',
    invalidPriceError: 'يرجى إدخال سعر صحيح بالقرش (رقمين عشريين بحد أقصى).',
    invalidQuantityError: 'يرجى إدخال كمية صحيحة (3 أرقام عشرية بحد أقصى).',
    invalidSlugError:
      'الرابط المختصر يجب أن يحتوي على حروف إنجليزية صغيرة وأرقام وشرطة فقط.',
    csvModalTitle: 'استيراد المنتجات عبر ملف CSV',
    csvFileLabel: 'اختر ملف CSV',
    csvTextareaLabel: 'أو الصق محتوى CSV مباشرة',
    csvTextareaPlaceholder:
      'sku,nameAr,slug,soldBy,unitType,costPricePiastres,sellingPricePiastres,...',
    csvSubmitBtn: 'بدء الاستيراد',
    csvSubmitting: 'جاري الاستيراد...',
    csvEmptyError: 'يرجى إدخال أو رفع محتوى CSV أولاً.',
    csvSummaryTitle: 'نتائج الاستيراد',
    csvTotalRows: 'إجمالي الصفوف',
    csvCreatedCount: 'تم الإنشاء',
    csvUpdatedCount: 'تم التحديث',
    csvSkippedCount: 'تم التجاهل',
    csvColRow: 'الصف',
    csvColSku: 'SKU',
    csvColField: 'الحقل',
    csvColMessage: 'رسالة الخطأ',
  },
  scaleConfigs: {
    title: 'إعدادات باركود الميزان',
    disabledNoticeTitle: 'ميزة الأصناف الموزونة غير مفعّلة',
    disabledNoticeBody:
      'تم إيقاف ميزة الأصناف الموزونة لهذا المتجر. لا يمكن استخدام أو حفظ إعدادات الميزان قبل تفعيل الميزة.',
    goToSettingsCta: 'الانتقال إلى إعدادات المتجر لتفعيلها',
    presetsTitle: 'اختيار تنسيق قياسي جاهز (Presets)',
    presetPlaceholder: 'اختر تنسيق ميزان قياسي للتعبئة السريعة...',
    inferTitle: 'التعلم من ملصق عينة',
    inferSubtitle:
      'امسح ملصقاً مطبوعاً من الميزان وأدخل كود الصنف والوزن أو السعر الظاهر على الملصق لاستنتاج الإعدادات تلقائياً.',
    sampleBarcodeLabel: 'باركود الملصق العينة (امسح بالاسكانر)',
    sampleBarcodePlaceholder: 'مثال: 2012345007503',
    knownProductCodeLabel: 'كود الصنف المعروف على الملصق',
    knownProductCodePlaceholder: 'مثال: 12345',
    valueTypeLabel: 'نوع القيمة المشفرة',
    knownValueLabel: 'القيمة الظاهرة على الملصق (وزن أو سعر)',
    knownValuePlaceholder: 'مثال: 0.750 أو 45.50',
    configNameLabel: 'اسم الإعداد (اختياري)',
    configNamePlaceholder: 'مثال: ميزان الأجبان الرئيسي',
    inferSubmitBtn: 'تحليل واستنتاج التنسيق',
    inferring: 'جاري التحليل...',
    previewTitle: 'معاينة النتيجة المستنتجة',
    previewPrefix: 'البادئة (Prefix)',
    previewBarcodeLen: 'طول الباركود',
    previewProductCodeLen: 'طول كود الصنف',
    previewValueLen: 'طول حقل القيمة',
    previewDecimals: 'الخانات العشرية',
    previewCheckDigit: 'خانة التحقق (Check Digit)',
    previewParsedValue: 'القيمة المقروءة',
    saveInferredBtn: 'حفظ التنسيق المستنتج',
    manualCreateTitle: 'إضافة تنسيق ميزان يدوياً',
    prefixLabel: 'البادئة (1 إلى 6 أرقام)',
    barcodeLengthLabel: 'إجمالي طول الباركود',
    productCodeLengthLabel: 'طول كود الصنف',
    valueLengthLabel: 'طول القيمة',
    valueDecimalsLabel: 'عدد الخانات العشرية (0-4)',
    hasCheckDigitLabel: 'يحتوي على خانة تحقق',
    createSubmitBtn: 'حفظ تنسيق الميزان',
    listTitle: 'تنسيقات الميزان المسجلة',
    emptyList: 'لا توجد إعدادات ميزان مسجلة حتى الآن.',
    colName: 'الاسم',
    colPrefix: 'البادئة',
    colLayout: 'التوزيع',
    colType: 'النوع / الكسور',
    colStatus: 'الحالة',
    activateBtn: 'تفعيل',
    deactivateBtn: 'تعطيل',
    createdSuccess: 'تم حفظ إعداد الميزان بنجاح.',
    updatedSuccess: 'تم تحديث إعداد الميزان.',
    deletedSuccess: 'تم حذف إعداد الميزان.',
    invalidNumbersError: 'يرجى التحقق من الأرقام المدخلة لإعداد الميزان.',
  },
  stock: {
    title: 'استلام المخزون وحركات الصنف',
    scanTitle: 'مسح باركود الصنف',
    scanPlaceholder: 'امسح باركود الصنف أو العبوة واضغط Enter...',
    scanBtn: 'بحث بالباركود',
    matchedBanner: 'تم تحديد الصنف:',
    currentStockLabel: 'الرصيد الحالي:',
    currentCostLabel: 'التكلفة الحالية:',
    updatedCostLabel: 'التكلفة المرجحة المحدثة:',
    receiveFormTitle: 'تسجيل وارد مخزون جديد',
    productLabel: 'المنتج',
    selectProductPlaceholder: 'اختر منتجاً...',
    quantityLabel: 'الكمية المستلمة',
    quantityPlaceholder: 'مثال: 10 أو 2.500',
    unitCostLabel: 'تكلفة الوحدة (ج.م - اختياري)',
    unitCostPlaceholder: 'مثال: 42.50',
    reasonLabel: 'السبب / ملاحظة (اختياري)',
    reasonPlaceholder: 'مثال: توريد فاتورة رقم 105',
    referenceLabel: 'المرجع (اختياري)',
    referencePlaceholder: 'مثال: PO-2026-01',
    submitBtn: 'تأكيد استلام المخزون',
    submitting: 'جاري التسجيل...',
    receiveSuccess: 'تم استلام المخزون وتسجيل الحركة بنجاح.',
    invalidQuantity: 'يرجى إدخال كمية موجبة صحيحة (بحد أقصى 3 أرقام عشرية).',
    invalidCost: 'يرجى إدخال تكلفة وحدة صحيحة.',
    movementsTitle: 'أحدث حركات المخزون',
    filterByProductLabel: 'تصفية الحركات حسب المنتج',
    emptyMovements: 'لا توجد حركات مخزون مسجلة.',
    colDate: 'التاريخ والوقت',
    colProduct: 'المنتج',
    colType: 'نوع الحركة',
    colBefore: 'قبل',
    colDelta: 'التغيير',
    colAfter: 'بعد',
    colUnitCost: 'تكلفة الوحدة',
    colReason: 'السبب',
  },
  settings: {
    title: 'إعدادات المتجر والميزات',
    featuresTitle: 'ميزات المتجر الاختيارية',
    featuresSubtitle:
      'التحكم في تفعيل أو تعطيل الميزات الإضافية على مستوى الخادم. التعديل متاح لمالك المتجر فقط.',
    featureUpdatedSuccess: 'تم تحديث حالة الميزة بنجاح.',
    ownerOnlyNote: 'عرض فقط — تعديل الإعدادات والميزات متاح لمالك المتجر فقط.',
    generalTitle: 'إعدادات المخزون والضرائب والفاتورة',
    allowNegativeStockLabel: 'السماح بالبيع مع مخزون سالب',
    defaultLowStockLabel: 'الحد الافتراضي لتنبيه انخفاض المخزون',
    maxCashierDiscountLabel: 'أقصى خصم مسموح للكاشير (نقاط أساس 0-10000)',
    pricesIncludeVatLabel: 'الأسعار شاملة ضريبة القيمة المضافة',
    taxRegNumberLabel: 'رقم التسجيل الضريبي (اختياري)',
    receiptHeaderLabel: 'ترويسة الإيصال بالعربية (اختياري)',
    receiptFooterLabel: 'تذييل الإيصال بالعربية (اختياري)',
    saveSettingsBtn: 'حفظ إعدادات المتجر',
    settingsUpdatedSuccess: 'تم حفظ إعدادات المتجر بنجاح.',
    invalidSettingsError: 'يرجى التحقق من القيم المدخلة في الإعدادات.',
    categoriesTitle: 'إدارة التصنيفات',
    catNameArLabel: 'اسم التصنيف بالعربية',
    catNameEnLabel: 'اسم التصنيف بالإنجليزية (اختياري)',
    catSlugLabel: 'الرابط المختصر (Slug)',
    catSortOrderLabel: 'الترتيب',
    createCatBtn: 'إضافة تصنيف',
    catCreatedSuccess: 'تم إنشاء التصنيف بنجاح.',
    catUpdatedSuccess: 'تم تحديث التصنيف بنجاح.',
    catDeletedSuccess: 'تم حذف التصنيف.',
    emptyCategories: 'لا توجد تصنيفات مضافة بعد.',
    colCatNameAr: 'الاسم بالعربية',
    colCatNameEn: 'الاسم بالإنجليزية',
    colCatSlug: 'Slug',
    colCatSort: 'الترتيب',
  },
  errors: {
    INVALID_JSON: 'بيانات الطلب غير صالحة.',
    VALIDATION_ERROR: 'يرجى التحقق من الحقول المدخلة.',
    INVALID_CREDENTIALS: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
    RATE_LIMITED: 'تم تجاوز عدد المحاولات المسموح بها. يرجى المحاولة لاحقاً.',
    UNAUTHORIZED: 'انتهت الجلسة، يرجى تسجيل الدخول مرة أخرى.',
    FORBIDDEN: 'ليس لديك صلاحية تنفيذ هذا الإجراء.',
    FEATURE_DISABLED: 'هذه الميزة غير مفعّلة لهذا المتجر.',
    POLICY_MISSING: 'خطأ في سياسة الوصول للمسار.',
    INVALID_ORIGIN: 'مصدر الطلب غير مسموح به.',
    NOT_FOUND: 'العنصر المطلوب غير موجود.',
    PRODUCT_NOT_FOUND: 'المنتج المطلوب غير موجود.',
    CATEGORY_NOT_FOUND: 'التصنيف المطلوب غير موجود.',
    SALE_NOT_FOUND: 'الفاتورة المطلوبة غير موجودة.',
    SCALE_CONFIG_NOT_FOUND: 'إعداد باركود الميزان غير موجود.',
    CONFLICT: 'يوجد تعارض مع البيانات الحالية، يرجى التحديث والمحاولة مجدداً.',
    IDEMPOTENCY_CONFLICT: 'مفتاح منع التكرار مستخدم بالفعل لطلب بيع مختلف.',
    SHIFT_NOT_OPEN: 'لا توجد وردية مفتوحة حالياً. يرجى فتح وردية أولاً.',
    SHIFT_ALREADY_OPEN: 'توجد وردية مفتوحة بالفعل لهذا الكاشير.',
    DISCOUNT_LIMIT_EXCEEDED: 'قيمة الخصم تتجاوز الحد المسموح به للكاشير.',
    PAYMENT_INSUFFICIENT: 'المبلغ المدفوع أقل من إجمالي الفاتورة.',
    USERNAME_TAKEN: 'اسم المستخدم مستخدم بالفعل في هذا المتجر.',
    DUPLICATE_SKU: 'رمز الصنف (SKU) مستخدم بالفعل في هذا المتجر.',
    DUPLICATE_SLUG: 'الرابط المختصر (Slug) مستخدم بالفعل في هذا المتجر.',
    DUPLICATE_BARCODE: 'الباركود مسجل بالفعل لمنتج آخر في هذا المتجر.',
    DUPLICATE_PREFIX: 'بادئة باركود الميزان مستخدمة بالفعل في إعداد نشط آخر.',
    INSUFFICIENT_STOCK: 'الكمية المتاحة في المخزون غير كافية.',
    INVALID_CSV: 'ملف CSV غير صالح أو يحتوي على تنسيق خاطئ.',
    CANNOT_DEACTIVATE_SELF: 'لا يمكنك تعطيل حسابك الحالي.',
    LAST_OWNER_REQUIRED: 'يجب أن يبقى مالك نشط واحد على الأقل للمتجر.',
    INTERNAL_ERROR: 'حدث خطأ غير متوقع في الخادم.',
    network: 'تعذر الاتصال بالخادم.',
    retryAfterPrefix: 'الوقت المتبقي بالثواني:',
  } satisfies Record<ApiErrorCode | 'network' | 'retryAfterPrefix', string>,
} as const;
