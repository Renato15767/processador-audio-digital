BEGIN TRANSACTION;
CREATE TABLE application_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
INSERT INTO "application_settings" VALUES('library_session_id','local-demo-entrega-2026');
CREATE TABLE guitar_jobs (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                original_name TEXT NOT NULL,
                processed_path TEXT NOT NULL,
                effects_json TEXT NOT NULL,
                sample_rate INTEGER NOT NULL,
                channels INTEGER NOT NULL,
                duration_seconds REAL NOT NULL,
                processing_ms REAL NOT NULL,
                created_at TEXT NOT NULL
            );
INSERT INTO "guitar_jobs" VALUES('17b8c419745148d4aa7f074a5d39471f','local-demo-entrega-2026','Demo-guitarra-sintetica.wav','guitar/17b8c419745148d4aa7f074a5d39471f.wav','[{"type":"overdrive","enabled":true,"drive":0.4,"mix":0.5}]',16000,1,6.0,3.05,'2026-11-27T16:57:34.097261+00:00');
CREATE TABLE guitar_presets (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                name TEXT NOT NULL,
                effects_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(session_id, name)
            );
INSERT INTO "guitar_presets" VALUES('2f8c48a9a67345178fdf7773cb9ef23e','local-demo-entrega-2026','Demo overdrive leve','[{"type":"overdrive","enabled":true,"drive":0.4,"mix":0.5}]','2026-11-27T16:57:34.106799+00:00');
CREATE TABLE presets (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                name TEXT NOT NULL,
                filter_type TEXT NOT NULL,
                implementation TEXT NOT NULL,
                cutoff_low REAL NOT NULL,
                cutoff_high REAL,
                filter_order INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(session_id, name)
            );
INSERT INTO "presets" VALUES('268e13e812f94c29be299fb91e743d8f','local-demo-entrega-2026','Demo passa-baixa 1000 Hz','lowpass','FIR',1000.0,NULL,64,'2026-11-27T16:57:34.104799+00:00');
CREATE TABLE process_jobs (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                original_name TEXT NOT NULL,
                original_path TEXT NOT NULL,
                processed_path TEXT NOT NULL,
                filter_type TEXT NOT NULL,
                implementation TEXT NOT NULL,
                cutoff_low REAL NOT NULL,
                cutoff_high REAL,
                filter_order INTEGER NOT NULL,
                sample_rate INTEGER NOT NULL,
                channels INTEGER NOT NULL,
                duration_seconds REAL NOT NULL,
                processing_ms REAL NOT NULL,
                created_at TEXT NOT NULL
            );
INSERT INTO "process_jobs" VALUES('f41dff421e504c73905d4bc798aed0ac','local-demo-entrega-2026','Demo-tres-tons.wav','original/f41dff421e504c73905d4bc798aed0ac.wav','processed/f41dff421e504c73905d4bc798aed0ac.wav','lowpass','FIR',1000.0,NULL,64,16000,1,6.0,1.72,'2026-11-27T16:57:34.076709+00:00');
INSERT INTO "process_jobs" VALUES('da0d7621acc3493587c99025643c84eb','local-demo-entrega-2026','Demo-tres-tons.wav','original/da0d7621acc3493587c99025643c84eb.wav','processed/da0d7621acc3493587c99025643c84eb.wav','highpass','FIR',1000.0,NULL,64,16000,1,6.0,1.66,'2026-11-27T16:57:34.087714+00:00');
CREATE INDEX idx_process_jobs_session_created
                ON process_jobs (session_id, created_at DESC);
CREATE INDEX idx_presets_session_created
                ON presets (session_id, created_at DESC);
CREATE INDEX idx_guitar_jobs_session_created
                ON guitar_jobs (session_id, created_at DESC);
CREATE INDEX idx_guitar_presets_session_created
                ON guitar_presets (session_id, created_at DESC);
COMMIT;
