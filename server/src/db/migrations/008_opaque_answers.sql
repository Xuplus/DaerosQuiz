-- Phase 11: an answer is stored as the question type's own JSON, no longer as
-- a list of tally keys. Multi-select answers were already a list of option
-- ids; true/false (["true"]) and single choice (["<id>"]) are unwrapped.
UPDATE game_answers
SET answer_json = CASE json_extract((SELECT quiz_snapshot_json FROM games WHERE games.id = game_answers.game_id), '$.questions[' || question_index || '].type')
  WHEN 'true_false' THEN CASE json_extract(answer_json, '$[0]') WHEN 'true' THEN 'true' ELSE 'false' END
  WHEN 'single' THEN json_quote(json_extract(answer_json, '$[0]'))
  ELSE answer_json
END
WHERE json_type(answer_json) = 'array';
