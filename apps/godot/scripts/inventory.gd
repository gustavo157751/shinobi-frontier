extends Control
## Tela de inventário (Fase 3, terceira tela): energia e itens do
## GET /inventory, com uso de consumível via POST /inventory/use.
## O servidor é a autoridade em quantidade, efeito e energia
## restaurada — o cliente só exibe o overview e recarrega depois do
## uso. Materiais ficam guardados para a forja, próxima tela.

const KIND_LABELS := {
	"CONSUMABLE": "Consumível",
	"MATERIAL": "Material",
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
		_message.text = "Carregando inventário..."
	var result := await ApiClient.inventory_overview()
	if result.ok:
		_render(result.data)
		_message.text = preserve_message
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		_message.text = preserve_message if not preserve_message.is_empty() else result.message


func _render(overview: Dictionary) -> void:
	_overview = overview
	_header.text = "Inventário — Energia %d/%d" % [
		int(overview.get("energy", 0)),
		int(overview.get("maxEnergy", 0)),
	]
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	var items: Array = overview.get("items", [])
	if items.is_empty():
		var empty := Label.new()
		empty.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		empty.text = (
			"A mochila está vazia. Complete missões para encontrar "
			+ "consumíveis e materiais. A energia também regenera "
			+ "com o tempo: 1 ponto por minuto."
		)
		_list.add_child(empty)
		return
	for item in items:
		if item is Dictionary:
			_list.add_child(_item_row(item))


func _item_row(item: Dictionary) -> VBoxContainer:
	var row := VBoxContainer.new()
	row.add_theme_constant_override("separation", 2)

	var code := str(item.get("code", ""))
	var title := Label.new()
	title.text = "%s  x%d" % [str(item.get("name", "")), int(item.get("quantity", 0))]
	title.add_theme_font_size_override("font_size", 20)
	row.add_child(title)

	var detail := Label.new()
	detail.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	detail.text = "%s  •  %d★\n%s" % [
		str(KIND_LABELS.get(str(item.get("kind", "")), str(item.get("kind", "")))),
		int(item.get("rarity", 0)),
		str(item.get("description", "")),
	]
	var effect: Variant = item.get("effect")
	if effect is Dictionary and int(effect.get("energy", 0)) > 0:
		detail.text += "\nRecupera %d de energia" % int(effect.get("energy", 0))
	elif not bool(item.get("usable", false)):
		detail.text += "\nMaterial guardado para a forja."
	row.add_child(detail)

	var button := Button.new()
	if not bool(item.get("usable", false)):
		button.text = "Material"
		button.disabled = true
	elif _busy_code == code:
		button.text = "Usando..."
		button.disabled = true
	elif not _busy_code.is_empty():
		button.text = "Usar"
		button.disabled = true
	elif int(_overview.get("energy", 0)) >= int(_overview.get("maxEnergy", 0)):
		button.text = "Energia cheia"
		button.disabled = true
	else:
		button.text = "Usar"
		button.pressed.connect(_on_use_pressed.bind(code))
	row.add_child(button)

	row.add_child(HSeparator.new())
	return row


func _on_use_pressed(item_code: String) -> void:
	if not _busy_code.is_empty():
		return
	_busy_code = item_code
	_message.text = "Usando item..."
	_render(_overview)
	var result := await ApiClient.inventory_use(item_code)
	_busy_code = ""
	if result.ok:
		var item: Dictionary = result.data.get("item", {})
		var message := "%s usado: %d de energia recuperados." % [
			str(item.get("name", "Item")),
			int(result.data.get("restored", 0)),
		]
		await _load(message)
	elif result.status == 401:
		get_tree().change_scene_to_file("res://scenes/login.tscn")
	else:
		# Erro do servidor na tela e lista recarregada do overview,
		# sem perder a mensagem de erro.
		await _load(result.message)


func _on_back_pressed() -> void:
	get_tree().change_scene_to_file("res://scenes/character.tscn")
