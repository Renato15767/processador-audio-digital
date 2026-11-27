-- Dados demonstrativos sintéticos; execute apenas em banco novo.
BEGIN TRANSACTION;
INSERT INTO "application_settings" VALUES('library_session_id','local-demo-entrega-2026');
INSERT INTO "guitar_jobs" VALUES('17b8c419745148d4aa7f074a5d39471f','local-demo-entrega-2026','Demo-guitarra-sintetica.wav','guitar/17b8c419745148d4aa7f074a5d39471f.wav','[{"type":"overdrive","enabled":true,"drive":0.4,"mix":0.5}]',16000,1,6.0,3.05,'2026-11-27T16:57:34.097261+00:00');
INSERT INTO "guitar_presets" VALUES('2f8c48a9a67345178fdf7773cb9ef23e','local-demo-entrega-2026','Demo overdrive leve','[{"type":"overdrive","enabled":true,"drive":0.4,"mix":0.5}]','2026-11-27T16:57:34.106799+00:00');
INSERT INTO "presets" VALUES('268e13e812f94c29be299fb91e743d8f','local-demo-entrega-2026','Demo passa-baixa 1000 Hz','lowpass','FIR',1000.0,NULL,64,'2026-11-27T16:57:34.104799+00:00');
INSERT INTO "process_jobs" VALUES('f41dff421e504c73905d4bc798aed0ac','local-demo-entrega-2026','Demo-tres-tons.wav','original/f41dff421e504c73905d4bc798aed0ac.wav','processed/f41dff421e504c73905d4bc798aed0ac.wav','lowpass','FIR',1000.0,NULL,64,16000,1,6.0,1.72,'2026-11-27T16:57:34.076709+00:00');
INSERT INTO "process_jobs" VALUES('da0d7621acc3493587c99025643c84eb','local-demo-entrega-2026','Demo-tres-tons.wav','original/da0d7621acc3493587c99025643c84eb.wav','processed/da0d7621acc3493587c99025643c84eb.wav','highpass','FIR',1000.0,NULL,64,16000,1,6.0,1.66,'2026-11-27T16:57:34.087714+00:00');
COMMIT;
