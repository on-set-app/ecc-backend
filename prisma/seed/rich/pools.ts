/**
 * Value pools for the rich dev seed — Egyptian names, places and profile
 * attributes, so the back-office shows plausible people instead of
 * "Talent 1 / Cairo / 1995-01-01" repeated fifty times.
 *
 * Every person carries an Arabic display name and a Latin transliteration:
 * the product is Arabic-first but the admin console is English, and a mixed
 * dataset is the only way to catch layout bugs in either script.
 */

export interface PersonName {
  /** Arabic, as the talent types it — becomes displayName. */
  readonly ar: string;
  /** Latin transliteration — becomes fullName / slug basis. */
  readonly en: string;
}

export const FEMALE_NAMES: readonly PersonName[] = [
  { ar: "سارة منصور", en: "Sara Mansour" },
  { ar: "نور الشريف", en: "Nour El Sherif" },
  { ar: "مريم عبد الله", en: "Mariam Abdallah" },
  { ar: "هبة القاضي", en: "Heba El Kady" },
  { ar: "ياسمين فؤاد", en: "Yasmin Fouad" },
  { ar: "دينا رشدي", en: "Dina Roshdy" },
  { ar: "ملك حجازي", en: "Malak Hegazy" },
  { ar: "رنا الشامي", en: "Rana El Shamy" },
  { ar: "سلمى بدر", en: "Salma Badr" },
  { ar: "ندى العزب", en: "Nada El Azab" },
  { ar: "فرح زكي", en: "Farah Zaki" },
  { ar: "ليلى مرسي", en: "Laila Morsy" },
  { ar: "جنى الديب", en: "Jana El Deeb" },
  { ar: "هنا شلبي", en: "Hana Shalaby" },
  { ar: "أميرة صابر", en: "Amira Saber" },
  { ar: "رقية النجار", en: "Roqaya El Naggar" },
  { ar: "شهد عثمان", en: "Shahd Osman" },
  { ar: "مي الفقي", en: "Mai El Feky" },
  { ar: "تسنيم راضي", en: "Tasneem Rady" },
  { ar: "بسمة الحداد", en: "Basma El Haddad" },
  { ar: "إسراء قنديل", en: "Esraa Kandil" },
  { ar: "رودينا سمير", en: "Rodina Samir" },
  { ar: "حبيبة الطوخي", en: "Habiba El Tokhy" },
  { ar: "زينب مختار", en: "Zeinab Mokhtar" },
  { ar: "آية سليمان", en: "Aya Soliman" },
];

export const MALE_NAMES: readonly PersonName[] = [
  { ar: "أحمد الجندي", en: "Ahmed El Gendy" },
  { ar: "محمد الشناوي", en: "Mohamed El Shennawy" },
  { ar: "يوسف الديب", en: "Youssef El Deeb" },
  { ar: "كريم عبد العزيز", en: "Karim Abdelaziz" },
  { ar: "عمر الحلواني", en: "Omar El Halwany" },
  { ar: "زياد فتحي", en: "Ziad Fathy" },
  { ar: "مازن الشاذلي", en: "Mazen El Shazly" },
  { ar: "طارق حلمي", en: "Tarek Helmy" },
  { ar: "هشام العدل", en: "Hesham El Adl" },
  { ar: "سيف الدين رمزي", en: "Seif El Din Ramzy" },
  { ar: "مصطفى الغريب", en: "Mostafa El Ghareeb" },
  { ar: "عبد الرحمن نبيل", en: "Abdelrahman Nabil" },
  { ar: "خالد الشريف", en: "Khaled El Sherif" },
  { ar: "رامي عبد الفتاح", en: "Ramy Abdelfattah" },
  { ar: "إسلام برهان", en: "Islam Borhan" },
  { ar: "حسام الليثي", en: "Hossam El Leithy" },
  { ar: "مروان قابيل", en: "Marwan Kabil" },
  { ar: "باسل عيد", en: "Basel Eid" },
  { ar: "أدهم السقا", en: "Adham El Sakka" },
  { ar: "نادر الشاعر", en: "Nader El Shaer" },
  { ar: "وليد منير", en: "Walid Mounir" },
  { ar: "شادي الصاوي", en: "Shady El Sawy" },
  { ar: "جمال البنا", en: "Gamal El Banna" },
  { ar: "فادي الأشقر", en: "Fady El Ashkar" },
  { ar: "تامر النادي", en: "Tamer El Nady" },
];

/** Stage names are optional in the product; these read like real ones. */
export const STAGE_NAME_SUFFIXES: readonly string[] = [
  "المصري",
  "السكندري",
  "الصعيدي",
  "النوبي",
  "الشرقاوي",
];

export interface Place {
  readonly city: string;
  readonly governorate: string;
  /** Street lines used for Project.addressLine (private until booked). */
  readonly streets: readonly string[];
}

export const PLACES: readonly Place[] = [
  {
    city: "القاهرة",
    governorate: "القاهرة",
    streets: [
      "١٢ شارع شامبليون، وسط البلد",
      "٤ شارع مراد، جاردن سيتي",
      "٣٣ شارع عباس العقاد، مدينة نصر",
    ],
  },
  {
    city: "الجيزة",
    governorate: "الجيزة",
    streets: [
      "٧ شارع الهرم، الهرم",
      "استوديو الجيزة، شارع الملك فيصل",
      "٢١ شارع البحر الأعظم",
    ],
  },
  {
    city: "الإسكندرية",
    governorate: "الإسكندرية",
    streets: ["٥ طريق الكورنيش، سيدي جابر", "١٨ شارع فؤاد، محطة الرمل"],
  },
  {
    city: "المنصورة",
    governorate: "الدقهلية",
    streets: ["٩ شارع الجمهورية، وسط المنصورة"],
  },
  {
    city: "أسوان",
    governorate: "أسوان",
    streets: ["كورنيش النيل، أمام جزيرة إلفنتين"],
  },
  {
    city: "الأقصر",
    governorate: "الأقصر",
    streets: ["شارع المعبد، البر الشرقي"],
  },
  { city: "بورسعيد", governorate: "بورسعيد", streets: ["١٤ شارع الجمهورية"] },
  {
    city: "الغردقة",
    governorate: "البحر الأحمر",
    streets: ["طريق شيراتون، الممشى السياحي"],
  },
  {
    city: "شرم الشيخ",
    governorate: "جنوب سيناء",
    streets: ["خليج نعمة، الممر التجاري"],
  },
  {
    city: "6 أكتوبر",
    governorate: "الجيزة",
    streets: ["استوديو مدينة الإنتاج الإعلامي، المحور المركزي"],
  },
];

/** Categories a real profile combines — the canonical six, no legacy values. */
export const CATEGORY_SETS: readonly (readonly string[])[] = [
  ["ACTOR"],
  ["ACTOR", "COMMERCIAL_TALENT"],
  ["ACTOR", "VOICE_OVER"],
  ["MODEL", "COMMERCIAL_TALENT"],
  ["EXTRA"],
  ["CONTENT_CREATOR", "COMMERCIAL_TALENT"],
  ["VOICE_OVER"],
  ["MODEL"],
  ["ACTOR", "MODEL", "COMMERCIAL_TALENT"],
  ["EXTRA", "COMMERCIAL_TALENT"],
];

export const SKILLS: readonly string[] = [
  "تمثيل مسرحي",
  "وقوف أمام الكاميرا",
  "رقص شرقي",
  "رقص معاصر",
  "غناء",
  "عزف عود",
  "فروسية",
  "سباحة",
  "قيادة سيارات",
  "فنون قتالية",
  "تعليق صوتي",
  "إلقاء شعر",
  "لهجة صعيدية",
  "لهجة إسكندرانية",
  "لغة إنجليزية بطلاقة",
  "لغة فرنسية",
  "يوجا",
  "كرة قدم",
  "تصوير فوتوغرافي",
  "مونتاج",
];

export const BIO_TEMPLATES: readonly string[] = [
  "ممثل{f} مسرحي{f} من {city}. اشتغلت في {n} أعمال بين مسرح وتليفزيون، وبدور دايمًا على أدوار فيها تحدي.",
  "خريج{f} المعهد العالي للفنون المسرحية. خبرة {n} سنوات في التمثيل أمام الكاميرا والإعلانات التجارية.",
  "موديل وممثل{f} إعلانات من {city}. اشتغلت مع أكتر من {n} علامة تجارية محلية وإقليمية.",
  "معلق{f} صوتي{f} بلهجات مصرية وفصحى. استوديو منزلي مجهز وتسليم في نفس اليوم.",
  "صانع{f} محتوى ومقدم{f} برامج. جمهور {n}٪ منه في مصر، والباقي الخليج.",
  "كومبارس محترف{f} متاح{f} للتصوير في {city} والمحافظات المجاورة، وعندي خبرة {n} سنة في مواقع التصوير.",
];

export const COMPANY_NAMES: readonly {
  readonly ar: string;
  readonly type: string;
}[] = [
  { ar: "استوديو النيل للإنتاج", type: "studio" },
  { ar: "شركة القاهرة السينمائية", type: "production_house" },
  { ar: "ميديا هب مصر", type: "agency" },
  { ar: "أفلام الدلتا", type: "production_house" },
  { ar: "استوديو الأهرام", type: "studio" },
  { ar: "كايرو كرييتيف", type: "agency" },
  { ar: "إنتاج الشرق الأوسط", type: "production_house" },
  { ar: "وكالة تالنت مصر", type: "agency" },
  { ar: "ريد سي فيلمز", type: "production_house" },
  { ar: "ستوديو ٦ أكتوبر", type: "studio" },
  { ar: "مشروع مستقل — منى راضي", type: "freelance" },
  { ar: "بلو نايل بيكتشرز", type: "production_house" },
];

export interface ProjectTemplate {
  readonly title: string;
  readonly type: string;
  readonly description: string;
  readonly roles: readonly {
    readonly title: string;
    readonly category: string;
    readonly description: string;
    readonly payStatus: string;
  }[];
}

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    title: "مسلسل «حكاية شارع»",
    type: "TV",
    description:
      "مسلسل درامي من ٣٠ حلقة يصور في القاهرة الكبرى. التصوير نهاري وليلي، والعقود بالشهر مع كشف حساب أسبوعي.",
    roles: [
      {
        title: "البطل — سيد",
        category: "ACTOR",
        description:
          "رجل في الثلاثينات، خبرة مسرحية مطلوبة، حضور قوي وقدرة على المشاهد الطويلة.",
        payStatus: "PAID",
      },
      {
        title: "الجارة — أم هاني",
        category: "ACTOR",
        description:
          "سيدة في الأربعينات، لهجة قاهرية أصيلة، مشاهد كوميدية خفيفة.",
        payStatus: "PAID",
      },
      {
        title: "كومبارس مقهى",
        category: "EXTRA",
        description:
          "مجموعة كومبارس لمشاهد المقهى، يومين تصوير، وجبات ومواصلات متوفرة.",
        payStatus: "PAID",
      },
    ],
  },
  {
    title: "إعلان «شاي العائلة»",
    type: "COMMERCIAL",
    description:
      "إعلان تليفزيوني ٤٥ ثانية لعلامة مشروبات ساخنة. تصوير يومين في استوديو بـ٦ أكتوبر، الاستخدام سنة واحدة داخل مصر.",
    roles: [
      {
        title: "الأم",
        category: "COMMERCIAL_TALENT",
        description:
          "سيدة ٣٠–٤٠ سنة، ملامح دافئة، ابتسامة طبيعية أمام الكاميرا.",
        payStatus: "PAID",
      },
      {
        title: "الابنة",
        category: "ACTOR",
        description:
          "طفلة ٧–١٠ سنوات مع موافقة ولي الأمر، مريحة أمام الكاميرا.",
        payStatus: "PAID",
      },
    ],
  },
  {
    title: "فيلم «طريق الصعيد»",
    type: "FILM",
    description:
      "فيلم روائي طويل يصور في أسوان والأقصر على مدى ستة أسابيع. الإقامة والانتقالات على الإنتاج.",
    roles: [
      {
        title: "الشيخ حسن",
        category: "ACTOR",
        description:
          "رجل فوق الخمسين، لهجة صعيدية إجبارية، خبرة سينمائية سابقة.",
        payStatus: "PAID",
      },
      {
        title: "ابنة القرية",
        category: "ACTOR",
        description: "ممثلة ١٨–٢٥ سنة، استعداد للسفر والإقامة في الموقع.",
        payStatus: "PAID",
      },
      {
        title: "صوت الراوي",
        category: "VOICE_OVER",
        description: "تعليق صوتي بالفصحى، جلسة تسجيل واحدة في استوديو القاهرة.",
        payStatus: "PAID",
      },
    ],
  },
  {
    title: "حملة سوشيال «صيف على البحر»",
    type: "SOCIAL",
    description:
      "حملة محتوى قصير لمنتجع في الغردقة. ٦ ريلز، تصوير ٣ أيام، النشر على حسابات المنتجع فقط.",
    roles: [
      {
        title: "صانع محتوى",
        category: "CONTENT_CREATOR",
        description:
          "صانع محتوى بجمهور نشط، يجيد التصوير الذاتي والمونتاج السريع.",
        payStatus: "PAID",
      },
      {
        title: "موديل شاطئ",
        category: "MODEL",
        description:
          "موديل مرتاح في تصوير خارجي نهاري، السفر والإقامة على الإنتاج.",
        payStatus: "BARTER",
      },
    ],
  },
  {
    title: "فيديو كليب «ليلة مصرية»",
    type: "MUSIC_VIDEO",
    description:
      "كليب أغنية شعبية، تصوير ليلة واحدة في وسط البلد مع فريق رقص كامل.",
    roles: [
      {
        title: "راقصة رئيسية",
        category: "ACTOR",
        description: "خلفية رقص قوية، بروفة يوم قبل التصوير.",
        payStatus: "PAID",
      },
      {
        title: "كومبارس شارع",
        category: "EXTRA",
        description:
          "مجموعة كومبارس لمشاهد الشارع الليلية، من الساعة ٨ مساءً حتى الفجر.",
        payStatus: "UNPAID",
      },
    ],
  },
  {
    title: "مؤتمر «مصر تبتكر» — مقدمو الحفل",
    type: "EVENT",
    description:
      "مؤتمر تقني ليومين في مركز المؤتمرات بالقاهرة الجديدة، تقديم بالعربي والإنجليزي.",
    roles: [
      {
        title: "مقدم رئيسي",
        category: "COMMERCIAL_TALENT",
        description: "إنجليزي بطلاقة، خبرة مؤتمرات، بدلة رسمية.",
        payStatus: "PAID",
      },
    ],
  },
  {
    title: "مسلسل ويب «أوضة ٢٠٤»",
    type: "WEB",
    description:
      "مسلسل ويب ٨ حلقات لمنصة رقمية، تصوير في موقع واحد بالإسكندرية.",
    roles: [
      {
        title: "نزيل الفندق",
        category: "ACTOR",
        description: "ممثل ٢٥–٣٥ سنة، مشاهد حوارية طويلة، بروفات مدفوعة.",
        payStatus: "PAID",
      },
      {
        title: "موظفة الاستقبال",
        category: "ACTOR",
        description: "ممثلة ٢٢–٣٠ سنة، لهجة إسكندرانية ميزة إضافية.",
        payStatus: "DEFERRED",
      },
    ],
  },
];

export const APPLICATION_NOTES: readonly string[] = [
  "اشتغلت دور قريب من ده في مسلسل السنة اللي فاتت، وأقدر أبعت مشهد لو حابين.",
  "متاح طول فترة التصوير، وعندي عربية خاصة للانتقال.",
  "ملفي فيه سيلف تيب حديث للدور، وممكن أصور تيب مخصص لو محتاجين.",
  "اللهجة الصعيدية لهجتي الأصلية، أنا من أسوان.",
  "خبرتي أغلبها إعلانات، بس عايز أجرب دراما وده الدور المناسب.",
  "أقدر أحضر بروفات قبل التصوير بأسبوع من غير تكلفة إضافية.",
];

export const RATING_COMMENTS_FOR_TALENT: readonly string[] = [
  "ملتزم بالمواعيد ومحترف في الموقع، هتعامل معاه تاني.",
  "أداء ممتاز وتفاعل سريع مع ملاحظات المخرج.",
  "وصل متأخر أول يوم لكن باقي الأيام كان منضبط.",
  "تعامل راقي مع الفريق، ومستعد للإعادة من غير مشاكل.",
];

export const RATING_COMMENTS_FOR_PRODUCER: readonly string[] = [
  "الإنتاج محترم والفلوس اتصرفت في ميعادها.",
  "الموقع منظم والوجبات والمواصلات كانت متوفرة.",
  "اتأخروا في الدفع أسبوعين بس تواصلوا وشرحوا السبب.",
  "تجربة ممتازة من أول الكاستينج لحد آخر يوم تصوير.",
];

export const REPORT_NOTES: readonly string[] = [
  "المنتج طلب مني أدفع رسوم اشتراك ٥٠٠ جنيه قبل الكاستينج.",
  "الحساب بيستخدم صور ممثلة معروفة وواضح إنه مزيف.",
  "رسائل متكررة خارج نطاق الشغل بعد ما رفضت الدور.",
  "الإعلان فيه رقم واتساب وطلب التواصل بره التطبيق.",
  "محتوى الدور غير لائق ومش مذكور في الوصف الأصلي.",
];

export const MESSAGE_BODIES: readonly string[] = [
  "أهلاً، شكرًا على التقديم. متاح للبروفة يوم الأحد الساعة ٤؟",
  "أكيد متاح، هبعت لحضرتك العنوان قبلها بيوم.",
  "ممكن تبعت لينا سيلف تيب للمشهد التاني من فضلك؟",
  "اتبعت دلوقتي على الملف، لو محتاجين إعادة قولوا لي.",
  "تمام، هنرد عليك خلال يومين بعد ما نخلص الكاستينج.",
];

export const TAPE_INSTRUCTIONS: readonly string[] = [
  "صور المشهد الأول من الصفحة ٣، لقطة متوسطة، إضاءة نهارية، بدون مؤثرات.",
  "سلايت في البداية: الاسم والطول والمدينة، بعدين المشهد كامل مرة واحدة.",
  "عايزين نشوف الدور بلهجتين: قاهرية وصعيدية، كل واحدة في تيك منفصل.",
];

export const TAPE_SIDES: readonly string[] = [
  "سيد: «الشارع ده عمره ما نام يا أم هاني… إحنا اللي بنغمض».",
  "حسن: «اللي راح راح، واللي فاضل نصيبه إننا نكمل».",
];

export const EXTERNAL_CREDITS: readonly {
  title: string;
  client: string;
  note: string;
}[] = [
  {
    title: "إعلان بنك القاهرة — رمضان",
    client: "بنك القاهرة",
    note: "دور رئيسي، بث تليفزيوني",
  },
  {
    title: "مسرحية «الليلة الكبيرة»",
    client: "مسرح الطليعة",
    note: "دور مساعد، ٣٠ عرض",
  },
  {
    title: "فيلم قصير «باب الخلق»",
    client: "مهرجان القاهرة السينمائي",
    note: "بطولة، عرض مهرجانات",
  },
  {
    title: "حملة فودافون الصيفية",
    client: "فودافون مصر",
    note: "موديل، سوشيال ميديا",
  },
  { title: "مسلسل «الاختيار» — مشهد ضيف", client: "سينرچي", note: "ضيف شرف" },
];

export const ALLERGY_NOTES: readonly string[] = [
  "حساسية من مكياج يحتوي على اللاتكس",
  "حساسية موسمية من الأتربة",
  "لا يوجد",
  "حساسية من المكسرات",
];

export const SCAR_NOTES: readonly string[] = [
  "ندبة صغيرة أعلى الحاجب الأيسر",
  "لا يوجد",
  "ندبة جراحية بالبطن غير ظاهرة في الملابس العادية",
  "وحمة على الذراع الأيمن",
];

export const FEARS: readonly string[] = [
  "المرتفعات",
  "الأماكن المغلقة",
  "الماء العميق",
  "الحيوانات",
  "النار",
];

export const LOOK_CHANGES: readonly string[] = [
  "قص الشعر",
  "صبغ الشعر",
  "حلاقة الذقن",
  "زيادة أو إنقاص الوزن",
  "وشم مؤقت",
];

export const VERIFICATION_KINDS: readonly string[] = [
  "NATIONAL_ID",
  "PASSPORT",
  "SYNDICATE_CARD",
];

export const REJECTION_REASONS: readonly string[] = [
  "الصورة غير واضحة، برجاء إعادة الرفع بإضاءة أفضل.",
  "البيانات لا تطابق الاسم المسجل في الحساب.",
  "المستند منتهي الصلاحية.",
];

export const PROJECT_REJECTION_REASONS: readonly string[] = [
  "الإعلان يطلب رسوم من المتقدمين، وده مخالف لشروط المنصة.",
  "وصف الدور غير مكتمل ولا يوضح طبيعة العمل أو الأجر.",
  "تم إدراج رقم تواصل مباشر في الوصف، برجاء الاعتماد على المحادثات داخل التطبيق.",
];
