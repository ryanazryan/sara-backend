ALTER TABLE nlp_interpretations ADD COLUMN supersededAt DATETIME(6) NULL, ADD UNIQUE KEY uq_nlp_interpretation_owner (idInterpretation,idPengguna);
