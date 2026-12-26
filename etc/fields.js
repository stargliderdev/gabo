/*
 * Library - fields, lists and columns.
 * Change labels, field order, grid columns and filters here.
 *
 * type: "text" | "int" | "textarea" | "tags"
 * lookup: key in APP_FIELDS.lookups (suggestions come from that table)
 * suggest: offer the values already used in this column (most used first)
 * span: width in twelfths of the form (12 = full width; default 3)
 * narrow: a short box (numbers up to 3 digits)
 * newRow: start a new line in the form
 * nolabel: no label above the box (the tab name says what it is)
 * wiki: a link icon next to the label that opens the Wikipedia page of the value
 * wide / half: same as span 12 / span 6
 */
window.APP_FIELDS = {
  groups: [
    { id: "general", label: "General" },
    { id: "edition", label: "Edition" },
    { id: "copy", label: "Copy" },
    { id: "tags", label: "Tags" },
    { id: "synopsis", label: "Synopsis" },
    { id: "observations", label: "Observations" }
  ],

  fields: [
    // General  (span: width in twelfths of the form; narrow: a short box for up to 3 digits)
    { col: "pu_title",            label: "Title",             group: "general", required: true, span: 10, max: 100, titleCase: true },
    { col: "pu_volume",           label: "Volume",            group: "general", type: "int", span: 2, narrow: true },
    { col: "pu_author",           label: "Author",            group: "general", lookup: "pu_author", span: 6, max: 150, wiki: true },
    { col: "pu_sub_title",        label: "Subtitle",          group: "general", span: 6, max: 255 },
    { col: "pu_type",             label: "Type",              group: "general", lookup: "pu_type", span: 6, max: 100 },
    { col: "pu_status",           label: "Status",            group: "general", lookup: "pu_status", span: 6, max: 80 },
    { col: "pu_isbn",             label: "ISBN",              group: "general", span: 3, max: 25, isbn: true },
    { col: "pu_dimensions",       label: "Dimensions",        group: "general", span: 3, max: 12, suggest: true },
    { col: "pu_pages",            label: "Pages",             group: "general", span: 2, max: 10 },
    { col: "pu_local",            label: "Location",          group: "general", lookup: "pu_local", span: 2, max: 10 },
    { col: "pu_cover",            label: "Binding",           group: "general", lookup: "pu_cover", span: 2, max: 16 },
    { col: "pu_collection",       label: "Collection",        group: "general", lookup: "pu_collection", span: 4, max: 80 },
    { col: "pu_volume_collection",label: "No. in collection", group: "general", type: "int", span: 2, narrow: true },
    { col: "pu_serie",            label: "Series",            group: "general", lookup: "pu_serie", span: 4, max: 100 },
    { col: "pu_volume_serie",     label: "No. in series",     group: "general", type: "int", span: 2, narrow: true },

    // Edition
    { col: "pu_title_original",   label: "Original title",    group: "edition", span: 12, max: 100 },
    { col: "pu_publisher",        label: "Publisher",         group: "edition", lookup: "pu_publisher", span: 4, max: 40 },
    { col: "pu_edition_place",    label: "Place of edition",  group: "edition", span: 4, max: 30 },
    { col: "pu_year",             label: "Year",              group: "edition", span: 2 },
    { col: "pu_edition",          label: "Edition no.",       group: "edition", type: "int", span: 2, narrow: true },
    { col: "pu_edition_date",     label: "Edition date",      group: "edition", span: 4, max: 8 },
    { col: "pu_editor",           label: "Editor",            group: "edition", span: 4, max: 80 },
    { col: "pu_print_number",     label: "Printing no.",      group: "edition", type: "int", span: 2, narrow: true },
    { col: "pu_isbn10",           label: "ISBN-10",           group: "edition", span: 3, max: 10, isbn: true, newRow: true },
    { col: "pu_dep_legal",        label: "Legal deposit",     group: "edition", span: 3, max: 20 },
    { col: "pu_language",         label: "Language",          group: "edition", lookup: "pu_language", span: 3, max: 30 },
    { col: "pu_translator",       label: "Translator",        group: "edition", span: 3, max: 255 },
    { col: "pu_preface",          label: "Preface",           group: "edition", span: 6, max: 150 },
    { col: "pu_tags",             label: "Tags",              group: "tags", type: "tags", span: 12, nolabel: true },

    // Copy
    { col: "pu_condition",        label: "Condition",         group: "copy", lookup: "pu_condition", span: 3, max: 40 },
    { col: "pu_classification",   label: "Classification",    group: "copy", lookup: "pu_classification", span: 3, max: 10 },
    { col: "pu_copy_number",      label: "Copy no.",          group: "copy", type: "int", span: 2, narrow: true },
    { col: "pu_inventory",        label: "Inventory",         group: "copy", span: 4, max: 20 },
    { col: "pu_weight",           label: "Weight",            group: "copy", span: 2, max: 6 },
    { col: "pu_price",            label: "Price",             group: "copy", span: 2, max: 8 },
    { col: "pu_price1",           label: "Price 1",           group: "copy", span: 2, max: 8 },
    { col: "pu_price2",           label: "Price 2",           group: "copy", span: 2, max: 8 },
    { col: "pu_source",           label: "Source",            group: "copy", span: 4, max: 40 },

    // Synopsis and Observations: one tab each, the text box fills the tab
    { col: "pu_sinopse",          label: "Synopsis",          group: "synopsis", type: "textarea", span: 12, nolabel: true },
    { col: "pu_obs",              label: "Observations",      group: "observations", type: "textarea", span: 12, nolabel: true }

    // Not shown in the form (the data stays in the database):
    // pu_draw (Drawings), pu_color (Colours), pu_design_cover (Cover design), pu_local_new (New location),
    // pu_printer (Printer)
  ],

  // Labels for columns that are not form fields
  extraLabels: { pu_id: "No.", pu_modified: "Modified" },

  // Main grid: columns shown by default (in order)
  grid: ["pu_id", "pu_title", "pu_author", "pu_type", "pu_status", "pu_local", "pu_year", "pu_publisher"],

  // Columns the user can show or hide with the "Columns" button (in display order)
  gridAvailable: ["pu_id", "pu_title", "pu_author", "pu_type", "pu_tags", "pu_status", "pu_serie", "pu_volume_serie",
                  "pu_collection", "pu_volume_collection", "pu_volume", "pu_local", "pu_year",
                  "pu_edition", "pu_edition_date", "pu_publisher", "pu_language", "pu_cover",
                  "pu_condition", "pu_isbn", "pu_pages", "pu_price", "pu_modified"],

  // Short headers for narrow grid columns (the form keeps the long labels)
  gridLabels: { pu_volume_serie: "No. series", pu_volume_collection: "No. coll.", pu_volume: "Vol.",
                pu_edition: "Ed.", pu_edition_date: "Ed. date", pu_copy_number: "Copy" },

  // Columns used by the free-text search
  search: ["pu_title", "pu_sub_title", "pu_title_original", "pu_author", "pu_isbn", "pu_isbn10",
           "pu_tags", "pu_publisher", "pu_collection", "pu_serie", "pu_obs", "pu_translator", "pu_draw"],

  // Filters in the bar at the top of the collection page
  filters: ["pu_type", "pu_status", "pu_serie", "pu_collection"],

  // Defaults for a new record: column -> parameter (params table).
  // The last value used is saved back to the parameter.
  defaultsFromParams: {
    pu_status: "LAST_STATUS",
    pu_type: "LAST_PUB_TYPE",
    pu_cover: "LAST_BINDING",
    pu_language: "LAST_LANGUAGE"
  },

  // List tables (suggestions and the "Lists" page)
  lookups: {
    pu_author:         { label: "Authors",        table: "authors",         id: "au_id",             name: "au_name" },
    pu_type:           { label: "Types",          table: "types",           id: "ty_id",             name: "ty_name",             order: "ty_order" },
    pu_status:         { label: "Statuses",        table: "status",          id: "status_id",         name: "status_name",         order: "status_order" },
    pu_language:       { label: "Languages",        table: "languages",       id: "language_id",       name: "language_name",       order: "language_order" },
    pu_cover:          { label: "Bindings",  table: "covers",          id: "cover_id",          name: "cover_name",          order: "cover_order" },
    pu_condition:      { label: "Conditions",      table: "conditions",      id: "condition_id",      name: "condition_name",      order: "condition_order" },
    pu_classification: { label: "Classifications", table: "classifications", id: "classification_id", name: "classification_name", order: "classification_order" },
    pu_local:          { label: "Locations",   table: "locals",          id: "local_id",          name: "local_name" },
    pu_collection:     { label: "Collections",      table: "collections",     id: "collection_id",     name: "collection_name" },
    pu_serie:          { label: "Series",         table: "series",          id: "serie_id",          name: "serie_name" },
    pu_publisher:      { label: "Publishers",       table: "publishers",      id: "publisher_id",      name: "publisher_name" }
  },

  // Status values shown in colour in the grid (values as stored in the database)
  statusColors: {
    "Na Colecção": "ok",
    "Emprestado": "warn",
    "Comprado aguarda": "info"
  }
};
