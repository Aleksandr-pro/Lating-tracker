-- Настройка «разрешить отмену отметок и правки» + причина отмены
ALTER TABLE settings ADD COLUMN allow_edits INTEGER NOT NULL DEFAULT 1;
ALTER TABLE checkins ADD COLUMN void_reason TEXT;
