-- Library - database structure.
-- Used by the local server to set up a new database, or an existing SQLite file that has no
-- Library tables yet (Settings -> Databases). Existing tables are never changed.

CREATE TABLE IF NOT EXISTS books         (             pu_id                INTEGER PRIMARY KEY AUTOINCREMENT,             pu_title             varchar(100),             pu_isbn              varchar(25),             pu_local              varchar(10),             pu_obs               text,             pu_tags              varchar(1024),             pu_volume            integer,             pu_type              varchar(100) default 'Romance',             pu_author            varchar(150) default 'Varios',             pu_sub_title         varchar(255),             pu_status            varchar(80) default 'Na Colecção',             pu_sinopse           text,             pu_year              varchar,             pu_modified          timestamp,             pu_local_new         varchar,             pu_volume_collection integer,             pu_copy_number       integer,             pu_edition_date      varchar(8),             pu_edition_place     varchar(30),             pu_price             varchar(8),             pu_source            varchar(40),             pu_language          varchar(30),             pu_edition           integer,             pu_condition         varchar(40),             pu_volume_serie      integer,             pu_classification    varchar(10),             pu_publisher         varchar(40),             pu_pages             varchar(10),             pu_dimensions        varchar(12),             pu_cover             varchar(16),             pu_collection        varchar(80),             pu_serie             varchar(100),             pu_translator        varchar(255),             pu_color varchar(150),             pu_draw      varchar(150),             pu_isbn10    char(10),             pu_dep_legal varchar(20),             pu_design_cover varchar(150),             pu_title_original varchar(100),             pu_printer varchar(80),             pu_weight char(6),             pu_print_number integer,             pu_preface varchar(150),             pu_inventory varchar(20),             pu_editor varchar(80)                      , pu_price1 varchar(8), pu_price2 varchar(8), pu_file_size integer);

CREATE TABLE IF NOT EXISTS authors     (au_id integer  PRIMARY KEY AUTOINCREMENT,         au_name varchar(150) not null,         UNIQUE (au_name));

CREATE TABLE IF NOT EXISTS classifications     (         classification_id integer PRIMARY KEY AUTOINCREMENT not null,         classification_name varchar(12) not null,         classification_order integer default 1 not null,         unique (classification_name)     );

CREATE TABLE IF NOT EXISTS conditions     (         condition_id integer PRIMARY KEY AUTOINCREMENT not null,         condition_name varchar(60) not null,         condition_order integer default 1 not null,         unique (condition_name)     );

CREATE TABLE IF NOT EXISTS languages     (         language_id integer PRIMARY KEY AUTOINCREMENT not null,         language_name varchar(40) not null,         language_order integer default 1 not null,         unique (language_name)     );

CREATE TABLE IF NOT EXISTS locals     (         local_id integer PRIMARY KEY AUTOINCREMENT not null,         local_name varchar(30) not null,         local_size_w integer default 200,         local_size_h integer default 210 not null,         local_size_c integer default 10 not null,         local_free_width integer default 0 not null,         local_use_of varchar(100),         unique (local_name)     );

CREATE TABLE IF NOT EXISTS words     (         word_id integer PRIMARY KEY AUTOINCREMENT not null,         word_value varchar(10) not null     );

CREATE TABLE IF NOT EXISTS sizes     (         size_id integer PRIMARY KEY AUTOINCREMENT not null,         size_name varchar(15) not null,         unique (size_name)     );

CREATE TABLE IF NOT EXISTS status         (         status_id integer PRIMARY KEY AUTOINCREMENT not null,         status_name varchar(80) not null,         status_order integer default 1 not null,         unique (status_name)         );

CREATE TABLE IF NOT EXISTS types     (  	ty_id integer PRIMARY KEY AUTOINCREMENT not null,         ty_name varchar(100) not null,         ty_order smallint default 1,         unique (ty_name)    );

CREATE TABLE IF NOT EXISTS covers     (         cover_id integer PRIMARY KEY AUTOINCREMENT not null,         cover_name varchar(30) not null,         cover_order integer default 1,         unique (cover_name)      );

CREATE TABLE IF NOT EXISTS tags         (         ta_id   INTEGER     not null  constraint tags_pk primary key autoincrement,         ta_name varchar(45) not null    unique         );

CREATE TABLE IF NOT EXISTS tags_reference         ( 	        tags_ref_id integer PRIMARY KEY AUTOINCREMENT NOT NULL, 	        tags_ref_book integer not null, 	        tags_ref_key varchar 	    );

CREATE TABLE IF NOT EXISTS publishers         (    publisher_id   INTEGER      not null             primary key autoincrement,             publisher_name varchar(100) not null         unique);

CREATE TABLE IF NOT EXISTS collections     (  	collection_id integer PRIMARY KEY AUTOINCREMENT not null,         collection_name varchar(100) not null,         unique (collection_name));

CREATE TABLE IF NOT EXISTS series     (  	serie_id integer PRIMARY KEY AUTOINCREMENT not null,         serie_name varchar(100) not null,         unique (serie_name)    );

CREATE TABLE IF NOT EXISTS "params"
(
	param_key varchar(20) not null,
	param_data TEXT,
	param_name varchar(50) default nd not null,
	param_level INT default 0 not null
);

-- digital books, magazines and documents (js/digital_files.js creates this table in older databases)
CREATE TABLE IF NOT EXISTS files (file_id integer PRIMARY KEY AUTOINCREMENT not null, file_book integer, file_approved integer default 0 not null, file_source text, file_name varchar(255), file_ext varchar(10), file_size integer, file_hash varchar(64), file_stored text, file_data text, file_added timestamp, file_approved_at timestamp);

CREATE TRIGGER IF NOT EXISTS files_on_book_delete AFTER DELETE ON books BEGIN DELETE FROM files WHERE file_book = OLD.pu_id; END;

CREATE INDEX IF NOT EXISTS books_title_idx on books(pu_title);

CREATE INDEX IF NOT EXISTS books_author_idx on books(pu_author);

CREATE INDEX IF NOT EXISTS books_status_idx on books(pu_status);

CREATE TRIGGER IF NOT EXISTS insert_into_authors         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO authors (au_name) VALUES (NEW.pu_author);         END;

CREATE TRIGGER IF NOT EXISTS update_authors_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO authors (au_name) VALUES (NEW.pu_author);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_types         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO types (ty_name) VALUES (NEW.pu_type);         END;

CREATE TRIGGER IF NOT EXISTS update_types_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO types (ty_name) VALUES (NEW.pu_type);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_status         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO status (status_name) VALUES (NEW.pu_status);         END;

CREATE TRIGGER IF NOT EXISTS update_status_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO status (status_name) VALUES (NEW.pu_status);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_languages         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO languages (language_name) VALUES (NEW.pu_language);         END;

CREATE TRIGGER IF NOT EXISTS update_languages_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO languages (language_name) VALUES (NEW.pu_language);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_covers         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO covers (cover_name) VALUES (NEW.pu_cover);         END;

CREATE TRIGGER IF NOT EXISTS update_covers_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO covers (cover_name) VALUES (NEW.pu_cover);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_conditions         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO conditions (condition_name) VALUES (NEW.pu_condition);         END;

CREATE TRIGGER IF NOT EXISTS update_conditions_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO conditions(condition_name) VALUES (NEW.pu_condition);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_classifications         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO classifications (classification_name) VALUES (NEW.pu_classification);         END;

CREATE TRIGGER IF NOT EXISTS update_classifications_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO classifications (classification_name) VALUES (NEW.pu_classification);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_locals         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO locals(local_name) VALUES (NEW.pu_local);         END;

CREATE TRIGGER IF NOT EXISTS update_locals_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO locals (local_name) VALUES (NEW.pu_local);         END;

CREATE TRIGGER IF NOT EXISTS insert_into_tags         AFTER INSERT ON tags_reference         BEGIN             INSERT OR IGNORE INTO tags (ta_name) VALUES (NEW.tags_ref_key);         END;

CREATE TRIGGER IF NOT EXISTS update_tags_on_update         AFTER UPDATE ON tags_reference         BEGIN             INSERT OR IGNORE INTO tags (ta_name) VALUES (NEW.tags_ref_key);         END;

CREATE TRIGGER IF NOT EXISTS collections_on_insert         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO collections (collection_name) VALUES (NEW.pu_collection);         END;

CREATE TRIGGER IF NOT EXISTS collections_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO collections (collection_name) VALUES (NEW.pu_collection);         END;

CREATE TRIGGER IF NOT EXISTS series_on_insert         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO series (serie_name) VALUES (NEW.pu_serie);         END;

CREATE TRIGGER IF NOT EXISTS series_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO series (serie_name) VALUES (NEW.pu_serie);         END;

CREATE TRIGGER IF NOT EXISTS publishers_on_insert         AFTER INSERT ON books         BEGIN             INSERT OR IGNORE INTO publishers (publisher_name) VALUES (NEW.pu_publisher);         END;

CREATE TRIGGER IF NOT EXISTS publishers_on_update         AFTER UPDATE ON books         BEGIN             INSERT OR IGNORE INTO publishers (publisher_name) VALUES (NEW.pu_publisher);         END;

-- starting values for the short lists and settings
INSERT OR IGNORE INTO status (status_name) VALUES ('Na Colecção');
INSERT OR IGNORE INTO status (status_name) VALUES ('Emprestado');
INSERT OR IGNORE INTO status (status_name) VALUES ('Comprado aguarda');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Tecnico');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Ensaio');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Romance');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Banda Desenhada');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Revista de BD');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Revista');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Revista Musica');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Revista Informática');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Teatro');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Poesia');
INSERT OR IGNORE INTO types (ty_name) VALUES ('Cartas');
INSERT OR IGNORE INTO languages (language_name) VALUES ('Português');
INSERT OR IGNORE INTO languages (language_name) VALUES ('Inglês');
INSERT OR IGNORE INTO covers (cover_name) VALUES ('Capa mole');
INSERT OR IGNORE INTO covers (cover_name) VALUES ('Capa dura');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('Novo');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('Usado');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('None');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('Astérix');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('Razoavel');
INSERT OR IGNORE INTO conditions (condition_name) VALUES ('Como novo');
INSERT OR IGNORE INTO words (word_value) VALUES ('de');
INSERT OR IGNORE INTO words (word_value) VALUES ('a');
INSERT OR IGNORE INTO words (word_value) VALUES ('em');
INSERT OR IGNORE INTO words (word_value) VALUES ('para');
INSERT OR IGNORE INTO words (word_value) VALUES ('com');
INSERT OR IGNORE INTO words (word_value) VALUES ('por');
INSERT OR IGNORE INTO words (word_value) VALUES ('um');
INSERT OR IGNORE INTO words (word_value) VALUES ('uma');
INSERT OR IGNORE INTO words (word_value) VALUES ('o');
INSERT OR IGNORE INTO words (word_value) VALUES ('no');
INSERT OR IGNORE INTO words (word_value) VALUES ('os');
INSERT OR IGNORE INTO words (word_value) VALUES ('as');
INSERT OR IGNORE INTO words (word_value) VALUES ('e');
INSERT OR IGNORE INTO words (word_value) VALUES ('do');
INSERT OR IGNORE INTO words (word_value) VALUES ('da');
INSERT OR IGNORE INTO words (word_value) VALUES ('dos');
INSERT OR IGNORE INTO words (word_value) VALUES ('das');
INSERT OR IGNORE INTO words (word_value) VALUES ('in');
INSERT OR IGNORE INTO words (word_value) VALUES ('and');
INSERT OR IGNORE INTO words (word_value) VALUES ('of');
INSERT OR IGNORE INTO words (word_value) VALUES ('the');
INSERT OR IGNORE INTO words (word_value) VALUES ('by');
INSERT OR IGNORE INTO words (word_value) VALUES ('que');
INSERT OR IGNORE INTO words (word_value) VALUES ('to');
INSERT OR IGNORE INTO words (word_value) VALUES ('at');
INSERT OR IGNORE INTO words (word_value) VALUES ('UFO');
INSERT OR IGNORE INTO words (word_value) VALUES ('ST');
INSERT OR IGNORE INTO words (word_value) VALUES ('V');
INSERT OR IGNORE INTO words (word_value) VALUES ('BD');
INSERT OR IGNORE INTO words (word_value) VALUES ('IX');
INSERT OR IGNORE INTO words (word_value) VALUES ('III');
INSERT OR IGNORE INTO words (word_value) VALUES ('IV');
INSERT OR IGNORE INTO words (word_value) VALUES ('I');
INSERT OR IGNORE INTO words (word_value) VALUES ('II');
INSERT OR IGNORE INTO words (word_value) VALUES ('OVNI');
INSERT OR IGNORE INTO words (word_value) VALUES ('XV');
INSERT OR IGNORE INTO words (word_value) VALUES ('XI');
INSERT OR IGNORE INTO words (word_value) VALUES ('VIII');
INSERT OR IGNORE INTO words (word_value) VALUES ('XII');
INSERT OR IGNORE INTO words (word_value) VALUES ('XXI');
INSERT OR IGNORE INTO words (word_value) VALUES ('XVII');
INSERT OR IGNORE INTO words (word_value) VALUES ('VII');
INSERT OR IGNORE INTO words (word_value) VALUES ('VI');
INSERT OR IGNORE INTO words (word_value) VALUES ('XIX');
INSERT OR IGNORE INTO words (word_value) VALUES ('X');
INSERT OR IGNORE INTO words (word_value) VALUES ('XVI');
INSERT OR IGNORE INTO words (word_value) VALUES ('XVIII');
INSERT OR IGNORE INTO words (word_value) VALUES ('XIV');
INSERT OR IGNORE INTO words (word_value) VALUES ('XIII');
INSERT OR IGNORE INTO words (word_value) VALUES ('XX');
INSERT OR IGNORE INTO words (word_value) VALUES ('ZX');
INSERT INTO params (param_key, param_data) SELECT 'SHOW_RECORDS', '80' WHERE NOT EXISTS (SELECT 1 FROM params WHERE param_key='SHOW_RECORDS');
INSERT INTO params (param_key, param_data) SELECT 'DB_VERSION', '4' WHERE NOT EXISTS (SELECT 1 FROM params WHERE param_key='DB_VERSION');
INSERT INTO params (param_key, param_data) SELECT 'LAST_STATUS', 'Na Colecção' WHERE NOT EXISTS (SELECT 1 FROM params WHERE param_key='LAST_STATUS');
INSERT INTO params (param_key, param_data) SELECT 'LAST_LANGUAGE', 'Português' WHERE NOT EXISTS (SELECT 1 FROM params WHERE param_key='LAST_LANGUAGE');
INSERT INTO params (param_key, param_data) SELECT 'LAST_BINDING', 'Capa mole' WHERE NOT EXISTS (SELECT 1 FROM params WHERE param_key='LAST_BINDING');
