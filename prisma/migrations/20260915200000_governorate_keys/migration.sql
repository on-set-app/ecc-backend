-- Q2.9 (QA P-38): governorates become taxonomy keys. Existing rows carry a
-- mix of Arabic labels and English keys in any case; normalise all three
-- tables to the canonical key. Unknown values are left untouched.

UPDATE "TalentProfile" AS t
SET "governorate" = k."key"
FROM (VALUES
    ('Cairo', 'القاهرة'),
    ('Giza', 'الجيزة'),
    ('Alexandria', 'الإسكندرية'),
    ('Qalyubia', 'القليوبية'),
    ('Sharqia', 'الشرقية'),
    ('Dakahlia', 'الدقهلية'),
    ('Gharbia', 'الغربية'),
    ('Monufia', 'المنوفية'),
    ('Beheira', 'البحيرة'),
    ('Kafr El Sheikh', 'كفر الشيخ'),
    ('Damietta', 'دمياط'),
    ('Port Said', 'بورسعيد'),
    ('Ismailia', 'الإسماعيلية'),
    ('Suez', 'السويس'),
    ('North Sinai', 'شمال سيناء'),
    ('South Sinai', 'جنوب سيناء'),
    ('Red Sea', 'البحر الأحمر'),
    ('New Valley', 'الوادي الجديد'),
    ('Matrouh', 'مطروح'),
    ('Beni Suef', 'بني سويف'),
    ('Fayoum', 'الفيوم'),
    ('Minya', 'المنيا'),
    ('Asyut', 'أسيوط'),
    ('Sohag', 'سوهاج'),
    ('Qena', 'قنا'),
    ('Luxor', 'الأقصر'),
    ('Aswan', 'أسوان')
) AS k("key", "ar")
WHERE t."governorate" = k."ar" OR lower(t."governorate") = lower(k."key");

UPDATE "ProducerProfile" AS t
SET "governorate" = k."key"
FROM (VALUES
    ('Cairo', 'القاهرة'),
    ('Giza', 'الجيزة'),
    ('Alexandria', 'الإسكندرية'),
    ('Qalyubia', 'القليوبية'),
    ('Sharqia', 'الشرقية'),
    ('Dakahlia', 'الدقهلية'),
    ('Gharbia', 'الغربية'),
    ('Monufia', 'المنوفية'),
    ('Beheira', 'البحيرة'),
    ('Kafr El Sheikh', 'كفر الشيخ'),
    ('Damietta', 'دمياط'),
    ('Port Said', 'بورسعيد'),
    ('Ismailia', 'الإسماعيلية'),
    ('Suez', 'السويس'),
    ('North Sinai', 'شمال سيناء'),
    ('South Sinai', 'جنوب سيناء'),
    ('Red Sea', 'البحر الأحمر'),
    ('New Valley', 'الوادي الجديد'),
    ('Matrouh', 'مطروح'),
    ('Beni Suef', 'بني سويف'),
    ('Fayoum', 'الفيوم'),
    ('Minya', 'المنيا'),
    ('Asyut', 'أسيوط'),
    ('Sohag', 'سوهاج'),
    ('Qena', 'قنا'),
    ('Luxor', 'الأقصر'),
    ('Aswan', 'أسوان')
) AS k("key", "ar")
WHERE t."governorate" = k."ar" OR lower(t."governorate") = lower(k."key");

UPDATE "Project" AS t
SET "governorate" = k."key"
FROM (VALUES
    ('Cairo', 'القاهرة'),
    ('Giza', 'الجيزة'),
    ('Alexandria', 'الإسكندرية'),
    ('Qalyubia', 'القليوبية'),
    ('Sharqia', 'الشرقية'),
    ('Dakahlia', 'الدقهلية'),
    ('Gharbia', 'الغربية'),
    ('Monufia', 'المنوفية'),
    ('Beheira', 'البحيرة'),
    ('Kafr El Sheikh', 'كفر الشيخ'),
    ('Damietta', 'دمياط'),
    ('Port Said', 'بورسعيد'),
    ('Ismailia', 'الإسماعيلية'),
    ('Suez', 'السويس'),
    ('North Sinai', 'شمال سيناء'),
    ('South Sinai', 'جنوب سيناء'),
    ('Red Sea', 'البحر الأحمر'),
    ('New Valley', 'الوادي الجديد'),
    ('Matrouh', 'مطروح'),
    ('Beni Suef', 'بني سويف'),
    ('Fayoum', 'الفيوم'),
    ('Minya', 'المنيا'),
    ('Asyut', 'أسيوط'),
    ('Sohag', 'سوهاج'),
    ('Qena', 'قنا'),
    ('Luxor', 'الأقصر'),
    ('Aswan', 'أسوان')
) AS k("key", "ar")
WHERE t."governorate" = k."ar" OR lower(t."governorate") = lower(k."key");
