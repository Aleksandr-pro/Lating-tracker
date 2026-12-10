-- Дата/время в UTC-строке теперь нужна только для совместимости.
-- Добавляем индекс для быстрой выборки отчётности по месяцам.
CREATE INDEX IF NOT EXISTS idx_checkins_date_student ON checkins (local_date, student_id);
-- Колонка для мягкого удаления записи администратором (отменить отметку).
ALTER TABLE checkins ADD COLUMN voided INTEGER NOT NULL DEFAULT 0;
