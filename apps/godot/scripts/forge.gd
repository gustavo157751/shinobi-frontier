extends Control
## Tela da forja (Fase 3, quarta tela): receitas do GET /crafting
## com insumos possuídos/necessários, custo em ryō, bloqueio por
## nível e disponibilidade calculados pelo servidor. Forjar
## (POST /crafting/craft) consome insumos e ryō no servidor e a tela
## recarrega o overview. Talentos são a última tela da fase.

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
		_message.text = "Carregando receitas..."
	var result := await ApiClient.crafting_overview()
	if result.ok:
		_render(result.data)
		_message.text = preserve_message
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = preserve_message if not preserve_message.is_empty() else result.message


func _render(overview: Dictionary) -> void:
	_overview = overview
	_header.text = "Forja — Nível %d  •  %d ryō  •  Energia %d/%d" % [
		int(overview.get("level", 0)),
		int(overview.get("gold", 0)),
		int(overview.get("energy", 0)),
		int(overview.get("maxEnergy", 0)),
	]
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	var recipes: Array = overview.get("recipes", [])
	if recipes.is_empty():
		var empty := Label.new()
		empty.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		empty.text = "Nenhuma receita disponível por enquanto."
		_list.add_child(empty)
		return
	for recipe in recipes:
		if recipe is Dictionary:
			_list.add_child(_recipe_row(recipe))


func _recipe_row(recipe: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var code := str(recipe.get("code", ""))
	var title := Label.new()
	title.text = str(recipe.get("name", ""))
	title.add_theme_font_size_override("font_size", 20)
	row.add_child(title)

	var output: Dictionary = recipe.get("output", {})
	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = "%s\nResultado: %s x%d\nInsumos: %s" % [
		str(recipe.get("description", "")),
		str(output.get("name", "")),
		int(output.get("quantity", 0)),
		_inputs_text(recipe),
	]
	if int(recipe.get("goldCost", 0)) > 0:
		detail.text += "\nCusto: %d ryō" % int(recipe.get("goldCost", 0))
	row.add_child(detail)

	var button := Button.new()
	if _busy_code == code:
		button.text = "Forjando..."
		button.disabled = true
	elif not _busy_code.is_empty():
		button.text = "Forjar"
		button.disabled = true
	elif bool(recipe.get("locked", false)):
		button.text = "Requer nível %d" % int(recipe.get("requiredLevel", 0))
		button.disabled = true
	elif not bool(recipe.get("affordable", false)):
		button.text = _unaffordable_reason(recipe)
		button.disabled = true
	else:
		button.text = "Forjar"
		button.pressed.connect(_on_craft_pressed.bind(code))
	row.add_child(button)

	row.add_child(HSeparator.new())
	return row


func _inputs_text(recipe: Dictionary) -> String:
	var parts: Array[String] = []
	var inputs: Array = recipe.get("inputs", [])
	for input in inputs:
		if input is Dictionary:
			parts.append("%s %d/%d" % [
				str(input.get("name", "")),
				int(input.get("owned", 0)),
				int(input.get("quantity", 0)),
			])
	return ", ".join(parts)


func _unaffordable_reason(recipe: Dictionary) -> String:
	# Só o rótulo do motivo: quem decide a disponibilidade é o
	# servidor (affordable); aqui só distinguimos o que falta.
	var inputs: Array = recipe.get("inputs", [])
	for input in inputs:
		if input is Dictionary and int(input.get("owned", 0)) < int(input.get("quantity", 0)):
			return "Materiais insuficientes"
	return "Ryō insuficiente"


func _on_craft_pressed(recipe_code: String) -> void:
	if not _busy_code.is_empty():
		return
	_busy_code = recipe_code
	_message.text = "Forjando..."
	_render(_overview)
	var result := await ApiClient.crafting_craft(recipe_code)
	_busy_code = ""
	if result.ok:
		var output: Dictionary = result.data.get("output", {})
		var message := "%s forjado com sucesso." % str(output.get("name", "Item"))
		await _load(message)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		# Erro do servidor na tela e lista recarregada do overview,
		# sem perder a mensagem de erro.
		await _load(result.message)


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
