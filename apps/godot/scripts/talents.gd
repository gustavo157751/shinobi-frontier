extends Control
## Tela de talentos (Fase 3, última tela): árvore do caminho do
## personagem via GET /talents, agrupada por degrau, com estado
## (aprendido, disponível, bloqueado) calculado pelo servidor —
## pontos e grupos de especialização exclusivos são dele. Aprender
## (POST /talents/learn) gasta o ponto no servidor e a tela
## recarrega o overview.

const PATH_LABELS := {
	"SHADOW_BLADE": "Lâmina das Sombras",
	"FLAME_EYE": "Olho das Chamas",
	"WIND_DANCER": "Dançarina dos Ventos",
	"WATER_CLAW": "Garra das Águas",
	"STONE_FIST": "Punho de Pedra",
}
const EFFECT_LABELS := {
	"strength": "Força",
	"vitality": "Vitalidade",
	"agility": "Agilidade",
	"intelligence": "Inteligência",
}

var _overview: Dictionary = {}
var _busy_code := ""

@onready var _header: Label = %Header
@onready var _list: VBoxContainer = %List
@onready var _message: Label = %Message
@onready var _back: Button = %Back


func _ready() -> void:
	_back.pressed.connect(_on_back_pressed)
	await _load()


func _load(preserve_message: String = "") -> void:
	if preserve_message.is_empty():
		_message.text = "Carregando talentos..."
	var result := await ApiClient.talents_overview()
	if result.ok:
		_render(result.data)
		_message.text = preserve_message
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = preserve_message if not preserve_message.is_empty() else result.message


func _render(overview: Dictionary) -> void:
	_overview = overview
	var path_label: String = PATH_LABELS.get(
		str(overview.get("path", "")), str(overview.get("path", ""))
	)
	_header.text = "Talentos — %s  •  Nível %d  •  Pontos %d (%d/%d)" % [
		path_label,
		int(overview.get("level", 0)),
		int(overview.get("available", 0)),
		int(overview.get("spent", 0)),
		int(overview.get("earned", 0)),
	]
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	var talents: Array = overview.get("talents", [])
	var tiers: Array[int] = []
	for talent in talents:
		if talent is Dictionary and not tiers.has(int(talent.get("tier", 0))):
			tiers.append(int(talent.get("tier", 0)))
	tiers.sort()
	for tier in tiers:
		var heading := Label.new()
		heading.text = "Degrau %d" % tier
		heading.add_theme_font_size_override("font_size", 20)
		_list.add_child(heading)
		for talent in talents:
			if talent is Dictionary and int(talent.get("tier", 0)) == tier:
				_list.add_child(_talent_row(talent))


func _talent_row(talent: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var code := str(talent.get("code", ""))
	var title := Label.new()
	title.text = str(talent.get("name", ""))
	title.add_theme_font_size_override("font_size", 18)
	row.add_child(title)

	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = str(talent.get("description", ""))
	var effect_text := _effect_text(talent)
	if not effect_text.is_empty():
		detail.text += "\n" + effect_text
	row.add_child(detail)

	var button := Button.new()
	if _busy_code == code:
		button.text = "Aprendendo..."
		button.disabled = true
	elif not _busy_code.is_empty():
		button.text = "Aprender"
		button.disabled = true
	elif bool(talent.get("learned", false)):
		button.text = "Aprendido"
		button.disabled = true
	elif bool(talent.get("locked", false)):
		button.text = "Requer nível %d" % int(talent.get("requiredLevel", 0))
		button.disabled = true
	elif not bool(talent.get("available", false)):
		button.text = "Indisponível"
		button.disabled = true
	else:
		var cost := int(talent.get("cost", 1))
		button.text = "Aprender · %d ponto%s" % [cost, "s" if cost != 1 else ""]
		button.pressed.connect(_on_learn_pressed.bind(code))
	row.add_child(button)

	row.add_child(HSeparator.new())
	return row


func _effect_text(talent: Dictionary) -> String:
	var parts: Array[String] = []
	var effect: Dictionary = talent.get("effect", {})
	for key in EFFECT_LABELS:
		if int(effect.get(key, 0)) > 0:
			parts.append("%s +%d" % [EFFECT_LABELS[key], int(effect.get(key, 0))])
	return "  •  ".join(parts)


func _on_learn_pressed(talent_code: String) -> void:
	if not _busy_code.is_empty():
		return
	_busy_code = talent_code
	_message.text = "Aprendendo talento..."
	_render(_overview)
	var result := await ApiClient.talents_learn(talent_code)
	_busy_code = ""
	if result.ok:
		var talent: Dictionary = result.data.get("talent", {})
		var message := "%s aprendido." % str(talent.get("name", "Talento"))
		await _load(message)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		# Erro do servidor na tela e lista recarregada do overview,
		# sem perder a mensagem de erro.
		await _load(result.message)


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
