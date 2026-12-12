/// <reference path="../pb_data/types.d.ts" />
// Drafts are accessible only through the AI worker and teacher routes.
migrate((app) => {
  const exams = app.findCollectionByNameOrId("exams");
  exams.fields.add(new JSONField({ name: "grading", maxSize: 300000 }));
  app.save(exams);

  const assignments = app.findCollectionByNameOrId("exam_assignments");
  const num = (name) => ({ type: "number", name, onlyInt: true });
  app.save(new Collection({
    type: "base", name: "exam_ai_reviews",
    fields: [
      { type: "relation", name: "assignment", required: true, collectionId: assignments.id, maxSelect: 1, cascadeDelete: true },
      { type: "text", name: "status", required: true, max: 12 },
      num("available"), num("attempts"),
      { type: "text", name: "lease", max: 64 },
      { type: "json", name: "snapshot", maxSize: 25000 },
      { type: "json", name: "tasks", maxSize: 350000 },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_exam_ai_assignment ON exam_ai_reviews (assignment)",
      "CREATE INDEX idx_exam_ai_available ON exam_ai_reviews (status, available)",
    ],
  }));
}, (app) => {
  app.delete(app.findCollectionByNameOrId("exam_ai_reviews"));
  const exams = app.findCollectionByNameOrId("exams");
  exams.fields.removeByName("grading");
  app.save(exams);
});
